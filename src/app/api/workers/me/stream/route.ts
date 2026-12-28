/**
 * A worker's event stream (docs/homes-build.md, P2.2 and P2.3). The worker
 * opens it with `after`, its durable receipt cursor, and keeps it open. The
 * home sends `hello`, then every command numbered after the cursor, then
 * queued commands as they're numbered, `request`s as it has them, and a
 * `ping` every 15 seconds. Each ping re-checks the key, so a revoked worker
 * gets `revoked` and is cut off within that interval, if the revoke itself
 * didn't already close the stream. A queued command whose chat or execution
 * no longer runs here at its generation is marked stale instead of sent, and
 * a send whose app context is no longer allowed is withdrawn just before the
 * device would take it (`createStreamPump`).
 *
 * The same ping timer closes the stream once the home hasn't heard from the
 * computer within the liveness window (docs/multi-device-spec.md, item 1). A
 * half-open stream never fails a write, so without this a laptop that slept
 * would stay listed, and shown online, for as long as its socket lived.
 */

import { readMaintenance } from '@/lib/service/maintenance';
import { runtimePeerRelease } from '@/lib/releases/runtime-identity';
import { checkDeviceFolders, folderSetupsFor } from '@/lib/setups/folders';
import type { NextRequest } from 'next/server';
import { uuidv7 } from 'uuidv7';
import type { WorkerCommandRecord } from '@/db/types';
import { getAckedEventSeq, getHome, getWorkerDevice, queuedSendsForDevice, staleQueuedCommands, takeCommandsForStream } from '@/lib/db/queries';
import { inTransaction } from '@/lib/effects/after-commit';
import { isDeviceConnected, registerConnection, workerGoneQuiet } from '@/lib/workers/hub';
import { deviceTerminalsGone } from '@/lib/terminal/remote';
import { WORKER_STREAM_PING_MS, type WorkerCommand, type WorkerStreamEvent } from '@/lib/workers/protocol';
import { requireWorker } from '@/lib/workers/route-auth';
import { settleUndelivered } from '@/lib/workers/undelivered';
import { announceDelivery, announceOpenSends } from '@/lib/workers/delivery';
import { publishDeviceUpdated } from '@/lib/realtime/bus';
import { createStreamPump } from '@/lib/workers/stream-pump';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const encoder = new TextEncoder();

function frame(event: WorkerStreamEvent): Uint8Array {
  return encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

function toWire(command: WorkerCommandRecord): WorkerCommand {
  return {
    id: command.id,
    seq: command.seq!,
    kind: command.kind,
    target: { executionId: command.executionId, chatSessionId: command.chatSessionId, generation: command.generation },
    actor: command.actor,
    issuedAt: command.createdAt,
    payload: command.payload,
  };
}

export async function GET(request: NextRequest) {
  const worker = requireWorker(request.headers);
  if (worker instanceof Response) return worker;
  const homeId = getHome()?.id ?? '';
  const after = Math.max(0, Number.parseInt(request.nextUrl.searchParams.get('after') ?? '0', 10) || 0);

  let cleanup: (() => void) | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        cleanup?.();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      const send = (event: WorkerStreamEvent) => {
        if (closed) return;
        controller.enqueue(frame(event));
      };
      // What this stream has sent, starting from what the worker has received.
      let cursor = after;
      const pump = createStreamPump({
        stopped: () => closed || !!readMaintenance(),
        // Ownership first: a command for a placement this device no longer
        // holds is never sent, and a send among them finishes its run (P2.6).
        settleStale: () => inTransaction((after) => {
          for (const command of staleQueuedCommands(worker.device.id)) settleUndelivered(command, after);
        }),
        // Recheck app access and selected-skill support on this connection,
        // including messages queued while the device was offline.
        recheck: async () => {
          const queued = queuedSendsForDevice(worker.device.id);
          if (queued.length) await (await import('@/lib/executor/adapter')).recheckQueuedSends(queued, worker.agreement.capabilities);
        },
        deliver: () => {
          for (const command of takeCommandsForStream(worker.device.id, cursor)) {
            send({ type: 'command', command: toWire(command) });
            cursor = Math.max(cursor, command.seq ?? cursor);
            // A message on its way to this device (P3.2).
            announceDelivery(command);
          }
        },
        onError: (error) => console.error('[workers] delivery pass failed', error),
      });
      const unregister = registerConnection({
        id: uuidv7(),
        deviceId: worker.device.id,
        openedAt: Date.now(),
        capabilities: worker.agreement.capabilities,
        send,
        wake: () => void pump(),
        close,
      });
      // Every screen showing this device's work learns it connected (P3.2).
      publishDeviceUpdated(worker.device.id);
      const ping = setInterval(() => {
        if (!getWorkerDevice(worker.apiKeyId)) {
          send({ type: 'revoked', message: `Local execution on ${worker.device.name} was turned off.` });
          close();
          return;
        }
        // Gone quiet: closed the way a drop is, so its sends say they wait,
        // every screen learns it, and its terminals end.
        if (workerGoneQuiet(worker.device.id)) {
          console.info(`[workers] ${worker.device.name} hasn't been heard from in a while: closing its stream`);
          close();
          return;
        }
        send({ type: 'ping' });
        void pump(); // Resume queued delivery when an idle update was deferred.
      }, WORKER_STREAM_PING_MS);
      cleanup = () => {
        clearInterval(ping);
        unregister();
        // Messages it hasn't confirmed now wait for it, and its work says it
        // dropped (P3.2).
        announceOpenSends(worker.device.id);
        publishDeviceUpdated(worker.device.id);
        // Its terminals can't be reached now: every viewer says so (P3.5).
        if (!isDeviceConnected(worker.device.id)) deviceTerminalsGone(worker.device.id, worker.device.name);
      };
      request.signal.addEventListener('abort', close);
      send({
        type: 'hello',
        homeId,
        deviceId: worker.device.id,
        protocol: worker.agreement.protocol,
        peer: runtimePeerRelease(),
        capabilities: worker.agreement.capabilities,
        ackedEventSeq: getAckedEventSeq(worker.device.id),
      });
      // Its folders, as the home records them, before any command that needs
      // them: the worker keeps no copy of its own (docs/homes-spec.md §4.1).
      send({ type: 'folders', setups: folderSetupsFor(worker.device.id) });
      void pump();
      // And whether they're still there.
      void checkDeviceFolders(worker.device.id).catch(() => {});
      // Terminal history imported from this device catches up (P2.9).
      void import('@/lib/import/remote').then(({ syncRemoteImportsOn }) => syncRemoteImportsOn(worker.device.id)).catch(() => {});
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

import * as prSuggestion from '@/lib/server/operations/sessions/[id]/pr-suggestion';
import * as launchPicker from '@/lib/server/operations/workspaces/picker';
import * as skillCommands from '@/lib/server/operations/skills/commands';
import { operationContext, unwrapOperation } from '@/lib/server/operation';
import { listAccountsNeedingYou } from '@/lib/integrations/attention';
import * as operation1 from "@/lib/server/operations/browser";
import * as operation2 from "@/lib/server/operations/calendar";
import * as operation3 from "@/lib/server/operations/claude-auth/login";
import * as operation4 from "@/lib/server/operations/claude-auth/status";
import * as operation5 from "@/lib/server/operations/claude-auth/stuck-sessions";
import * as operation9 from "@/lib/server/operations/integrations/approve";
import * as operation10 from "@/lib/server/operations/integrations/auth-configs";
import * as operation11 from "@/lib/server/operations/integrations/auth-configs/default";
import * as operation0 from "@/lib/server/operations/integrations/connect";
import * as operation6 from "@/lib/server/operations/integrations/connectDirect";
import * as operation12 from "@/lib/server/operations/integrations/connections";
import * as operation7 from "@/lib/server/operations/integrations/disconnect";
import * as operation13 from "@/lib/server/operations/integrations/mcp-servers";
import * as operation8 from "@/lib/server/operations/integrations/mcp-servers/[id]";
import * as operation264 from "@/lib/server/operations/integrations/mcp-servers/detect-auth";
import * as operation14 from "@/lib/server/operations/integrations/pending-approvals";
import * as operation16 from "@/lib/server/operations/integrations/requests/[eventId]";
import * as operation17 from "@/lib/server/operations/integrations/run";
import * as operation18 from "@/lib/server/operations/integrations/status";
import * as operation19 from "@/lib/server/operations/integrations/tasks";
import * as operation20 from "@/lib/server/operations/integrations/test";
import * as operation21 from "@/lib/server/operations/integrations/toolkits";
import * as operation22 from "@/lib/server/operations/integrations/write-policy";
import * as operation23 from "@/lib/server/operations/deck";
import * as operation24 from "@/lib/server/operations/deck/[id]";
import * as operation25 from "@/lib/server/operations/deck/[id]/revert";
import * as operation26 from "@/lib/server/operations/deck/generate";
import * as operation27 from "@/lib/server/operations/deck/instructions";
import * as operation28 from "@/lib/server/operations/deck/reconcile";
import * as operation29 from "@/lib/server/operations/deck/trigger";
import * as operation30 from "@/lib/server/operations/deck/versions";
import * as operation256 from "@/lib/server/operations/desktop/oauth/cancel";
import * as operation255 from "@/lib/server/operations/dev/sessions/[id]/inject";
import * as operation254 from "@/lib/server/operations/dev/sessions/scratch";
import * as operation31 from "@/lib/server/operations/devices";
import * as operation32 from "@/lib/server/operations/devices/[id]";
import * as operation33 from "@/lib/server/operations/devices/[id]/folders";
import * as operation34 from "@/lib/server/operations/devices/[id]/harnesses";
import * as operation35 from "@/lib/server/operations/devices/[id]/keys";
import * as deviceFold from "@/lib/server/operations/devices/[id]/fold";
import * as deviceSetupPlan from "@/lib/server/operations/devices/[id]/setup-plan";
import * as operation36 from "@/lib/server/operations/devices/[id]/keys/[keyId]";
import * as operation37 from "@/lib/server/operations/devices/associate";
import * as operation38 from "@/lib/server/operations/devices/me/desktop-notifications";
import * as operation39 from "@/lib/server/operations/document-chat";
import * as operation40 from "@/lib/server/operations/entities/[type]/[id]/backlinks";
import * as operation41 from "@/lib/server/operations/entities/sessions";
import * as operation42 from "@/lib/server/operations/entities/titles";
import * as operation43 from "@/lib/server/operations/entity-brief";
import * as operation44 from "@/lib/server/operations/entity-versions";
import * as operation45 from "@/lib/server/operations/entity-versions/[id]/revert";
import * as operation46 from "@/lib/server/operations/executions/[id]/notify-scope-change";
import * as operation52 from "@/lib/server/operations/executions/[id]/preview-urls";
import * as operation47 from "@/lib/server/operations/executions/[id]/preview/logs";
import * as operation48 from "@/lib/server/operations/executions/[id]/preview/pin";
import * as operation49 from "@/lib/server/operations/executions/[id]/preview/start";
import * as operation50 from "@/lib/server/operations/executions/[id]/preview/status";
import * as operation51 from "@/lib/server/operations/executions/[id]/preview/stop";
import * as operation53 from "@/lib/server/operations/executions/[id]/retry-setup-script";
import * as operation54 from "@/lib/server/operations/executions/[id]/review";
import * as operation55 from "@/lib/server/operations/executions/[id]/review-context";
import * as operation56 from "@/lib/server/operations/executions/[id]/stop-agent";
import * as operation57 from "@/lib/server/operations/executions/[id]/tasks";
import * as operation58 from "@/lib/server/operations/fs/browse";
import * as operation59 from "@/lib/server/operations/fs/favicon";
import * as operation60 from "@/lib/server/operations/fs/installed-apps";
import * as operation61 from "@/lib/server/operations/fs/mkdir";
import * as operation62 from "@/lib/server/operations/fs/open";
import * as operation63 from "@/lib/server/operations/fs/pick-folder";
import * as operation64 from "@/lib/server/operations/gh/status";
import * as operation65 from "@/lib/server/operations/harness/auth";
import * as operation66 from "@/lib/server/operations/harness/cursor/key";
import * as operation263 from "@/lib/server/operations/harness/default";
import * as operation67 from "@/lib/server/operations/harness/harnesses";
import * as operation262 from "@/lib/server/operations/harness/rate-limits";
import * as operation68 from "@/lib/server/operations/harness/models";
import * as operation69 from "@/lib/server/operations/harness/models/custom";
import * as modelFavorites from "@/lib/server/operations/harness/models/favorites";
import * as recentModels from "@/lib/server/operations/harness/models/recent";
import * as operation70 from "@/lib/server/operations/harness/models/enabled";
import * as operation71 from "@/lib/server/operations/harness/opencode/oauth";
import * as operation72 from "@/lib/server/operations/harness/opencode/operations/[id]/retry";
import * as operation73 from "@/lib/server/operations/harness/opencode/providers";
import * as operation74 from "@/lib/server/operations/harness/opencode/providers/[providerId]";
import * as operation75 from "@/lib/server/operations/harness/skills/global";
import * as operation76 from "@/lib/server/operations/harness/verify";
import * as operation77 from "@/lib/server/operations/heartbeat";
import * as operation257 from "@/lib/server/operations/home";
import * as operation258 from "@/lib/server/operations/home/terminals";
import * as operation259 from "@/lib/server/operations/home/terminals/[terminalId]";
import * as operation260 from "@/lib/server/operations/home/terminals/[terminalId]/input";
import * as operation261 from "@/lib/server/operations/home/terminals/[terminalId]/resize";
import * as operation78 from "@/lib/server/operations/imports/agents";
import * as operation79 from "@/lib/server/operations/imports/agents/refresh";
import * as operation80 from "@/lib/server/operations/notifications/channels";
import * as operation81 from "@/lib/server/operations/notifications/channels/[id]";
import * as operation82 from "@/lib/server/operations/notifications/channels/[id]/test";
import * as operation83 from "@/lib/server/operations/notifications/deliveries";
import * as operation84 from "@/lib/server/operations/notifications/digests";
import * as operation85 from "@/lib/server/operations/notifications/digests/[id]";
import * as operation86 from "@/lib/server/operations/notifications/telegram/bot";
import * as operation87 from "@/lib/server/operations/notifications/telegram/chats";
import * as operation88 from "@/lib/server/operations/notifications/telegram/claim";
import * as operation92 from "@/lib/server/operations/notifications/web-push/public-key";
import * as operation91 from "@/lib/server/operations/notifications/web-push/status";
import * as operation89 from "@/lib/server/operations/notifications/web-push/subscribe";
import * as operation90 from "@/lib/server/operations/notifications/web-push/unsubscribe";
import * as operation93 from "@/lib/server/operations/onboarding/about-suggestion";
import * as operation94 from "@/lib/server/operations/onboarding/area-suggestions";
import * as operation95 from "@/lib/server/operations/coordinator-chat";
import * as operation96 from "@/lib/server/operations/coordinator-chat/history";
import * as operation97 from "@/lib/server/operations/coordinator-chat/resume";
import * as operation98 from "@/lib/server/operations/preview/settings";
import * as operation99 from "@/lib/server/operations/preview/settings/test";
import * as operation100 from "@/lib/server/operations/recents";
import * as operation101 from "@/lib/server/operations/reference-folders";
import * as operation102 from "@/lib/server/operations/reference-folders/[id]";
import * as operation103 from "@/lib/server/operations/reference-folders/[id]/archive";
import * as operation104 from "@/lib/server/operations/reference-folders/[id]/tree";
import * as operation105 from "@/lib/server/operations/runs";
import * as operation106 from "@/lib/server/operations/runs/[id]";
import * as operation107 from "@/lib/server/operations/runs/[id]/observe";
import * as operation108 from "@/lib/server/operations/runs/stats";
import * as operation109 from "@/lib/server/operations/search";
import * as operation110 from "@/lib/server/operations/service";
import * as operation111 from "@/lib/server/operations/service/awake";
import * as operation112 from "@/lib/server/operations/service/environment";
import * as operation113 from "@/lib/server/operations/service/speech";
import * as operation114 from "@/lib/server/operations/service/update";
import * as operation115 from "@/lib/server/operations/service/update/policy";
import * as operationServiceTouch from "@/lib/server/operations/service/touch";
import * as operationServiceComputer from "@/lib/server/operations/service/computer";
import * as operationServiceHolding from "@/lib/server/operations/service/holding";
import * as operationServiceRollback from "@/lib/server/operations/service/update/rollback";
import * as operation116 from "@/lib/server/operations/sessions/[id]";
import * as operation117 from "@/lib/server/operations/sessions/[id]/archive";
import * as operation118 from "@/lib/server/operations/sessions/[id]/auto-merge";
import * as operation119 from "@/lib/server/operations/sessions/[id]/background-tasks";
import * as sessionBoardCard from "@/lib/server/operations/sessions/[id]/board-card";
import * as sessionAskPulls from "@/lib/server/operations/sessions/[id]/ask-pulls";
import * as sessionSettleAsk from "@/lib/server/operations/sessions/[id]/settle-ask";
import * as sessionPlan from "@/lib/server/operations/sessions/[id]/plan";
import * as operation120 from "@/lib/server/operations/sessions/[id]/close-chat";
import * as operation121 from "@/lib/server/operations/sessions/[id]/commit";
import * as operation122 from "@/lib/server/operations/sessions/[id]/continue";
import * as operation123 from "@/lib/server/operations/sessions/[id]/deliveries";
import * as operation124 from "@/lib/server/operations/sessions/[id]/deliveries/[eventId]/cancel";
import * as operation125 from "@/lib/server/operations/sessions/[id]/diff";
import * as operation126 from "@/lib/server/operations/sessions/[id]/diff-stats";
import * as operation127 from "@/lib/server/operations/sessions/[id]/dir";
import * as operation128 from "@/lib/server/operations/sessions/[id]/entities";
import * as operation129 from "@/lib/server/operations/sessions/[id]/events";
import * as operation130 from "@/lib/server/operations/sessions/[id]/file";
import * as operation131 from "@/lib/server/operations/sessions/[id]/file/create";
import * as operation132 from "@/lib/server/operations/sessions/[id]/file/rename";
import * as operation133 from "@/lib/server/operations/sessions/[id]/file/resolve-conflict";
import * as operation134 from "@/lib/server/operations/sessions/[id]/help-with-error";
import * as operation135 from "@/lib/server/operations/sessions/[id]/history";
import * as operation136 from "@/lib/server/operations/sessions/[id]/interrupt";
import * as operation266 from "@/lib/server/operations/sessions/[id]/issues";
import * as operation137 from "@/lib/server/operations/sessions/[id]/merge";
import * as operation138 from "@/lib/server/operations/sessions/[id]/messages";
import * as operation139 from "@/lib/server/operations/sessions/[id]/new-chat";
import * as operation251 from "@/lib/server/operations/sessions/[id]/open";
import * as operation140 from "@/lib/server/operations/sessions/[id]/pending-input";
import * as operation141 from "@/lib/server/operations/sessions/[id]/pending-input/[requestId]";
import * as operation142 from "@/lib/server/operations/sessions/[id]/picker";
import * as operation143 from "@/lib/server/operations/sessions/[id]/pin";
import * as operation144 from "@/lib/server/operations/sessions/[id]/pr";
import * as operation145 from "@/lib/server/operations/sessions/[id]/pr-link";
import * as operation146 from "@/lib/server/operations/sessions/[id]/prs";
import * as operation147 from "@/lib/server/operations/sessions/[id]/pull-base";
import * as operation148 from "@/lib/server/operations/sessions/[id]/pull-upstream";
import * as operation149 from "@/lib/server/operations/sessions/[id]/push";
import * as operation150 from "@/lib/server/operations/sessions/[id]/read";
import * as operation151 from "@/lib/server/operations/sessions/[id]/reconcile";
import * as operation152 from "@/lib/server/operations/sessions/[id]/reference-folders";
import * as operation153 from "@/lib/server/operations/sessions/[id]/references";
import * as operation154 from "@/lib/server/operations/sessions/[id]/resolve-conflicts";
import * as operation155 from "@/lib/server/operations/sessions/[id]/restart";
import * as operation156 from "@/lib/server/operations/sessions/[id]/resync";
import * as operation157 from "@/lib/server/operations/sessions/[id]/retry-setup";
import * as operation158 from "@/lib/server/operations/sessions/[id]/retry-setup-script";
import * as operation159 from "@/lib/server/operations/sessions/[id]/review";
import * as operation160 from "@/lib/server/operations/sessions/[id]/review/open";
import * as operation161 from "@/lib/server/operations/sessions/[id]/runtime-status";
import * as operation162 from "@/lib/server/operations/executions/[id]/scratchpad";
import * as operationSharedPad from "@/lib/server/operations/sessions/[id]/shared-scratchpad";
import * as operation163 from "@/lib/server/operations/sessions/[id]/slash-commands";
import * as operation164 from "@/lib/server/operations/sessions/[id]/status";
import * as operation165 from "@/lib/server/operations/sessions/[id]/take-over-import";
import * as operation166 from "@/lib/server/operations/sessions/[id]/tasks/[taskId]/stop";
import * as operation167 from "@/lib/server/operations/sessions/[id]/terminals";
import * as operation249 from "@/lib/server/operations/sessions/[id]/terminals/[terminalId]";
import * as operation168 from "@/lib/server/operations/sessions/[id]/terminals/[terminalId]/input";
import * as operation169 from "@/lib/server/operations/sessions/[id]/terminals/[terminalId]/resize";
import * as operation170 from "@/lib/server/operations/sessions/[id]/transfer";
import * as operation171 from "@/lib/server/operations/sessions/[id]/transfer/deliver";
import * as operation172 from "@/lib/server/operations/sessions/[id]/transfer/finish";
import * as operation173 from "@/lib/server/operations/sessions/[id]/transfer/resume";
import * as operation174 from "@/lib/server/operations/sessions/[id]/transfer/working-state";
import * as operation175 from "@/lib/server/operations/sessions/[id]/tree";
import * as operation269 from "@/lib/server/operations/sessions/[id]/tool-calls";
import * as operation176 from "@/lib/server/operations/sessions/[id]/unpin";
import * as operation177 from "@/lib/server/operations/sessions/[id]/unread";
import * as operation178 from "@/lib/server/operations/sessions/[id]/view";
import * as operation179 from "@/lib/server/operations/sessions/[id]/wip";
import * as operation180 from "@/lib/server/operations/sessions/diff-stats";
import * as operation181 from "@/lib/server/operations/sessions/history";
import * as operation182 from "@/lib/server/operations/sessions/needs-review";
import * as operation183 from "@/lib/server/operations/sessions/pending-input";
import * as operation184 from "@/lib/server/operations/sessions/rail";
import * as operation185 from "@/lib/server/operations/sessions/search";
import * as operation186 from "@/lib/server/operations/settings/base-url";
import * as operation187 from "@/lib/server/operations/settings/base-url/auto-tunnel";
import * as operation188 from "@/lib/server/operations/settings/base-url/beamd";
import * as operation189 from "@/lib/server/operations/settings/base-url/tunnel-name";
import * as operation190 from "@/lib/server/operations/skills";
import * as operation191 from "@/lib/server/operations/skills/[ref]";
import * as operation193 from "@/lib/server/operations/skills/[ref]/commit";
import * as operation265 from "@/lib/server/operations/skills/[ref]/file";
import * as operation192 from "@/lib/server/operations/skills/[ref]/move";
import * as operation194 from "@/lib/server/operations/stream";
import * as operation195 from "@/lib/server/operations/stream/[id]";
import * as operation196 from "@/lib/server/operations/stream/[id]/dismiss";
import * as operation197 from "@/lib/server/operations/stream/[id]/reopen";
import * as operation198 from "@/lib/server/operations/stream/[id]/retry";
import * as operation199 from "@/lib/server/operations/stream/autonomy";
import * as operation200 from "@/lib/server/operations/stream/decisions";
import * as operation201 from "@/lib/server/operations/stream/decisions/[id]/accept";
import * as operation202 from "@/lib/server/operations/stream/decisions/[id]/correct";
import * as operation203 from "@/lib/server/operations/stream/decisions/[id]/undo";
import * as operation204 from "@/lib/server/operations/stream/passes";
import * as operation205 from "@/lib/server/operations/stream/passes/[id]/seen";
import * as operation206 from "@/lib/server/operations/stream/triage";
import * as operation207 from "@/lib/server/operations/system/host-info";
import * as operation208 from "@/lib/server/operations/tasks/[id]/continue-targets";
import * as operation253 from "@/lib/server/operations/transcribe";
import * as operation209 from "@/lib/server/operations/triggers";
import * as operation210 from "@/lib/server/operations/triggers/[id]";
import * as operation211 from "@/lib/server/operations/user-state";
import * as operation212 from "@/lib/server/operations/workspaces";
import * as operation224 from "@/lib/server/operations/workspaces/[id]";
import * as operation218 from "@/lib/server/operations/workspaces/[id]/archive";
import * as operation225 from "@/lib/server/operations/workspaces/[id]/base-status";
import * as operation226 from "@/lib/server/operations/workspaces/[id]/branches";
import * as operation227 from "@/lib/server/operations/workspaces/[id]/chat";
import * as operation229 from "@/lib/server/operations/workspaces/[id]/chat/history";
import * as operation228 from "@/lib/server/operations/workspaces/[id]/chat/new";
import * as operation230 from "@/lib/server/operations/workspaces/[id]/chat/resume";
import * as operation231 from "@/lib/server/operations/workspaces/[id]/integration-scopes";
import * as operation221 from "@/lib/server/operations/workspaces/[id]/dir";
import * as operation214 from "@/lib/server/operations/workspaces/[id]/file";
import * as operation219 from "@/lib/server/operations/workspaces/[id]/file/create";
import * as operation220 from "@/lib/server/operations/workspaces/[id]/file/rename";
import * as operation222 from "@/lib/server/operations/workspaces/[id]/file/resolve-conflict";
import * as operation232 from "@/lib/server/operations/workspaces/[id]/folders";
import * as operation267 from "@/lib/server/operations/workspaces/[id]/folders/primary";
import * as operation268 from "@/lib/server/operations/workspaces/new-folder";
import * as operation233 from "@/lib/server/operations/workspaces/[id]/folders/[deviceId]";
import * as operation234 from "@/lib/server/operations/workspaces/[id]/folders/[deviceId]/linked/[referenceFolderId]";
import * as operation235 from "@/lib/server/operations/workspaces/[id]/github/issues";
import * as operation236 from "@/lib/server/operations/workspaces/[id]/github/issues/[number]";
import * as operation237 from "@/lib/server/operations/workspaces/[id]/github/prs";
import * as operation238 from "@/lib/server/operations/workspaces/[id]/github/prs/[number]";
import * as operation252 from "@/lib/server/operations/workspaces/[id]/open";
import * as operation239 from "@/lib/server/operations/workspaces/[id]/preview/restore-set";
import * as operation223 from "@/lib/server/operations/workspaces/[id]/previews";
import * as operation240 from "@/lib/server/operations/workspaces/[id]/pull-base";
import * as operation241 from "@/lib/server/operations/workspaces/[id]/referenced-by";
import * as operation242 from "@/lib/server/operations/workspaces/[id]/run-on";
import * as operation243 from "@/lib/server/operations/workspaces/[id]/sessions";
import * as operation244 from "@/lib/server/operations/workspaces/[id]/setups";
import * as operation245 from "@/lib/server/operations/workspaces/[id]/tasks";
import * as operation215 from "@/lib/server/operations/workspaces/[id]/terminals";
import * as operation250 from "@/lib/server/operations/workspaces/[id]/terminals/[terminalId]";
import * as operation216 from "@/lib/server/operations/workspaces/[id]/terminals/[terminalId]/input";
import * as operation217 from "@/lib/server/operations/workspaces/[id]/terminals/[terminalId]/resize";
import * as operation213 from "@/lib/server/operations/workspaces/[id]/tree";
import * as operation246 from "@/lib/server/operations/workspaces/detect-stack";
import * as operation247 from "@/lib/server/operations/workspaces/preview-files";
import * as operation248 from "@/lib/server/operations/workspaces/reorder";
import { viewerProcedure as p, sharedProcedure as sp, sharedActionProcedure, router } from './init';

export const taskProcedures = {
  continueTargetsGet: sp.input(operation208.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation208.GET(input, operationContext(ctx.request, input, "/tasks/[id]/continue-targets")))),
};

export const internalRouters = {
  integrations: router({
    connectPost: p.input(operation0.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation0.POST(input, operationContext(ctx.request, input, "/integrations/connect")))),
    connectDirectPost: p.input(operation6.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation6.POST(input, operationContext(ctx.request, input, "/integrations/connectDirect")))),
    disconnectPost: p.input(operation7.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation7.POST(input, operationContext(ctx.request, input, "/integrations/disconnect")))),
    mcpServersPatch: p.input(operation8.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation8.PATCH(input, operationContext(ctx.request, input, "/integrations/mcp-servers/[id]")))),
    mcpServerPost: p.input(operation8.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation8.POST(input, operationContext(ctx.request, input, "/integrations/mcp-servers/[id]")))),
    mcpServersDelete: p.input(operation8.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation8.DELETE(input, operationContext(ctx.request, input, "/integrations/mcp-servers/[id]")))),
    // Read-only probe of how a custom server authenticates, as its URL is typed (no REST route).
    mcpServersDetectAuth: p.input(operation264.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation264.POST(input, operationContext(ctx.request, input, "/integrations/mcp-servers/detect-auth")))),
    // The accounts only the person can fix, for the rail's Connect accounts (src/lib/integrations/attention.ts).
    attentionGet: p.query(() => listAccountsNeedingYou()),
    approvePost: p.input(operation9.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation9.POST(input, operationContext(ctx.request, input, "/integrations/approve")))),
    authConfigsGet: p.input(operation10.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation10.GET(input, operationContext(ctx.request, input, "/integrations/auth-configs")))),
    authConfigsPost: p.input(operation10.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation10.POST(input, operationContext(ctx.request, input, "/integrations/auth-configs")))),
    authConfigsDelete: p.input(operation10.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation10.DELETE(input, operationContext(ctx.request, input, "/integrations/auth-configs")))),
    authConfigsDefaultPost: p.input(operation11.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation11.POST(input, operationContext(ctx.request, input, "/integrations/auth-configs/default")))),
    connectionsGet: p.input(operation12.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation12.GET(input, operationContext(ctx.request, input, "/integrations/connections")))),
    mcpServersGet: p.input(operation13.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation13.GET(input, operationContext(ctx.request, input, "/integrations/mcp-servers")))),
    mcpApprovalPolicyPatch: p.input(operation13.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation13.PATCH(input, operationContext(ctx.request, input, "/integrations/mcp-servers")))),
    mcpServersPost: p.input(operation13.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation13.POST(input, operationContext(ctx.request, input, "/integrations/mcp-servers")))),
    pendingApprovalsGet: p.input(operation14.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation14.GET(input, operationContext(ctx.request, input, "/integrations/pending-approvals")))),
    requestsEventIdPost: p.input(operation16.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation16.POST(input, operationContext(ctx.request, input, "/integrations/requests/[eventId]")))),
    runPost: p.input(operation17.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation17.POST(input, operationContext(ctx.request, input, "/integrations/run")))),
    statusGet: p.input(operation18.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation18.GET(input, operationContext(ctx.request, input, "/integrations/status")))),
    tasksGet: p.input(operation19.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation19.GET(input, operationContext(ctx.request, input, "/integrations/tasks")))),
    testPost: p.input(operation20.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation20.POST(input, operationContext(ctx.request, input, "/integrations/test")))),
    toolkitsGet: p.input(operation21.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation21.GET(input, operationContext(ctx.request, input, "/integrations/toolkits")))),
    writePolicyGet: p.input(operation22.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation22.GET(input, operationContext(ctx.request, input, "/integrations/write-policy")))),
    writePolicyPost: p.input(operation22.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation22.POST(input, operationContext(ctx.request, input, "/integrations/write-policy")))),
  }),
  browser: router({
    list: p.input(operation1.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation1.GET(input, operationContext(ctx.request, input, "/browser")))),
    update: p.input(operation1.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation1.PATCH(input, operationContext(ctx.request, input, "/browser")))),
    create: p.input(operation1.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation1.POST(input, operationContext(ctx.request, input, "/browser")))),
  }),
  calendar: router({
    list: p.input(operation2.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation2.GET(input, operationContext(ctx.request, input, "/calendar")))),
  }),
  claudeAuth: router({
    loginPost: p.input(operation3.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation3.POST(input, operationContext(ctx.request, input, "/claude-auth/login")))),
    statusGet: p.input(operation4.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation4.GET(input, operationContext(ctx.request, input, "/claude-auth/status")))),
    stuckSessionsGet: p.input(operation5.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation5.GET(input, operationContext(ctx.request, input, "/claude-auth/stuck-sessions")))),
  }),
  deck: router({
    list: p.input(operation23.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation23.GET(input, operationContext(ctx.request, input, "/deck")))),
    get: p.input(operation24.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation24.GET(input, operationContext(ctx.request, input, "/deck/[id]")))),
    update: p.input(operation24.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation24.PATCH(input, operationContext(ctx.request, input, "/deck/[id]")))),
    revertPost: p.input(operation25.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation25.POST(input, operationContext(ctx.request, input, "/deck/[id]/revert")))),
    generatePost: p.input(operation26.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation26.POST(input, operationContext(ctx.request, input, "/deck/generate")))),
    instructionsGet: p.input(operation27.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation27.GET(input, operationContext(ctx.request, input, "/deck/instructions")))),
    instructionsPut: p.input(operation27.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation27.PUT(input, operationContext(ctx.request, input, "/deck/instructions")))),
    reconcilePost: p.input(operation28.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation28.POST(input, operationContext(ctx.request, input, "/deck/reconcile")))),
    triggerGet: p.input(operation29.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation29.GET(input, operationContext(ctx.request, input, "/deck/trigger")))),
    triggerPut: p.input(operation29.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation29.PUT(input, operationContext(ctx.request, input, "/deck/trigger")))),
    versionsGet: p.input(operation30.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation30.GET(input, operationContext(ctx.request, input, "/deck/versions")))),
    current: p.input(operation23.CURRENTInput).query(async ({ input, ctx }) => unwrapOperation(await operation23.CURRENT(input, operationContext(ctx.request, input, "/deck")))),
  }),
  devices: router({
    list: p.input(operation31.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation31.GET(input, operationContext(ctx.request, input, "/devices")))),
    create: p.input(operation31.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation31.POST(input, operationContext(ctx.request, input, "/devices")))),
    update: p.input(operation32.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation32.PATCH(input, operationContext(ctx.request, input, "/devices/[id]")))),
    delete: p.input(operation32.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation32.DELETE(input, operationContext(ctx.request, input, "/devices/[id]")))),
    foldersGet: p.input(operation33.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation33.GET(input, operationContext(ctx.request, input, "/devices/[id]/folders")))),
    harnessesGet: p.input(operation34.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation34.GET(input, operationContext(ctx.request, input, "/devices/[id]/harnesses")))),
    foldGet: p.input(deviceFold.GETInput).query(async ({ input, ctx }) => unwrapOperation(await deviceFold.GET(input, operationContext(ctx.request, input, "/devices/[id]/fold")))),
    foldPost: p.input(deviceFold.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await deviceFold.POST(input, operationContext(ctx.request, input, "/devices/[id]/fold")))),
    setupPlanGet: p.input(deviceSetupPlan.GETInput).query(async ({ input, ctx }) => unwrapOperation(await deviceSetupPlan.GET(input, operationContext(ctx.request, input, "/devices/[id]/setup-plan")))),
    keysPost: p.input(operation35.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation35.POST(input, operationContext(ctx.request, input, "/devices/[id]/keys")))),
    keysKeyIdDelete: p.input(operation36.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation36.DELETE(input, operationContext(ctx.request, input, "/devices/[id]/keys/[keyId]")))),
    associatePost: p.input(operation37.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation37.POST(input, operationContext(ctx.request, input, "/devices/associate")))),
    meDesktopNotificationsGet: p.input(operation38.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation38.GET(input, operationContext(ctx.request, input, "/devices/me/desktop-notifications")))),
    meDesktopNotificationsPost: p.input(operation38.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation38.POST(input, operationContext(ctx.request, input, "/devices/me/desktop-notifications")))),
  }),
  documentChat: router({
    list: p.input(operation39.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation39.GET(input, operationContext(ctx.request, input, "/document-chat")))),
    create: p.input(operation39.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation39.POST(input, operationContext(ctx.request, input, "/document-chat")))),
  }),
  entities: router({
    backlinksTypeGet: sharedActionProcedure('read').input(operation40.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation40.GET(input, operationContext(ctx.request, input, "/entities/[type]/[id]/backlinks")))),
    sessionsGet: sharedActionProcedure('read').input(operation41.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation41.GET(input, operationContext(ctx.request, input, "/entities/sessions")))),
    titlesGet: sp.input(operation42.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation42.GET(input, operationContext(ctx.request, input, "/entities/titles")))),
  }),
  entityBrief: router({
    list: p.input(operation43.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation43.GET(input, operationContext(ctx.request, input, "/entity-brief")))),
    create: p.input(operation43.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation43.POST(input, operationContext(ctx.request, input, "/entity-brief")))),
  }),
  entityVersions: router({
    list: sp.input(operation44.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation44.GET(input, operationContext(ctx.request, input, "/entity-versions")))),
    revertPost: sp.input(operation45.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation45.POST(input, operationContext(ctx.request, input, "/entity-versions/[id]/revert")))),
  }),
  executions: router({
    notifyScopeChangePost: p.input(operation46.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation46.POST(input, operationContext(ctx.request, input, "/executions/[id]/notify-scope-change")))),
    previewLogsGet: sp.input(operation47.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation47.GET(input, operationContext(ctx.request, input, "/executions/[id]/preview/logs")))),
    previewPinPost: sp.input(operation48.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation48.POST(input, operationContext(ctx.request, input, "/executions/[id]/preview/pin")))),
    previewStartPost: sp.input(operation49.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation49.POST(input, operationContext(ctx.request, input, "/executions/[id]/preview/start")))),
    previewStatusGet: sp.input(operation50.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation50.GET(input, operationContext(ctx.request, input, "/executions/[id]/preview/status")))),
    previewStopPost: sp.input(operation51.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation51.POST(input, operationContext(ctx.request, input, "/executions/[id]/preview/stop")))),
    previewUrlsPut: sp.input(operation52.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation52.PUT(input, operationContext(ctx.request, input, "/executions/[id]/preview-urls")))),
    scratchpadGet: sp.input(operation162.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation162.GET(input, operationContext(ctx.request, input, "/executions/[id]/scratchpad")))),
    scratchpadPut: sp.input(operation162.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation162.PUT(input, operationContext(ctx.request, input, "/executions/[id]/scratchpad")))),
    retrySetupScriptPost: sp.input(operation53.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation53.POST(input, operationContext(ctx.request, input, "/executions/[id]/retry-setup-script")))),
    reviewPost: sharedActionProcedure('editContent').input(operation54.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation54.POST(input, operationContext(ctx.request, input, "/executions/[id]/review")))),
    reviewContextGet: sharedActionProcedure('read').input(operation55.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation55.GET(input, operationContext(ctx.request, input, "/executions/[id]/review-context")))),
    stopAgentPost: p.input(operation56.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation56.POST(input, operationContext(ctx.request, input, "/executions/[id]/stop-agent")))),
    tasksGet: sharedActionProcedure('read').input(operation57.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation57.GET(input, operationContext(ctx.request, input, "/executions/[id]/tasks")))),
  }),
  fs: router({
    browseGet: sp.input(operation58.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation58.GET(input, operationContext(ctx.request, input, "/fs/browse")))),
    faviconPost: p.input(operation59.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation59.POST(input, operationContext(ctx.request, input, "/fs/favicon")))),
    installedAppsGet: p.input(operation60.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation60.GET(input, operationContext(ctx.request, input, "/fs/installed-apps")))),
    mkdirPost: sp.input(operation61.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation61.POST(input, operationContext(ctx.request, input, "/fs/mkdir")))),
    openPost: p.input(operation62.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation62.POST(input, operationContext(ctx.request, input, "/fs/open")))),
    pickFolderPost: p.input(operation63.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation63.POST(input, operationContext(ctx.request, input, "/fs/pick-folder")))),
  }),
  gh: router({
    statusGet: sp.input(operation64.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation64.GET(input, operationContext(ctx.request, input, "/gh/status")))),
  }),
  harness: router({
    modelFavoritesGet: sp.input(modelFavorites.GETInput).query(async ({ input, ctx }) => unwrapOperation(await modelFavorites.GET(input, operationContext(ctx.request, input, "/harness/models/favorites")))),
    modelFavoritesPut: sp.input(modelFavorites.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await modelFavorites.PUT(input, operationContext(ctx.request, input, "/harness/models/favorites")))),
    recentModelsGet: sp.input(recentModels.GETInput).query(async ({ input, ctx }) => unwrapOperation(await recentModels.GET(input, operationContext(ctx.request, input, "/harness/models/recent")))),
    authPost: sp.input(operation65.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation65.POST(input, operationContext(ctx.request, input, "/harness/auth")))),
    authGet: sp.input(operation65.POSTInput).query(async ({ input, ctx }) => unwrapOperation(await operation65.POST(input, operationContext(ctx.request, input, "/harness/auth")))),
    cursorKeyGet: sp.input(operation66.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation66.GET(input, operationContext(ctx.request, input, "/harness/cursor/key")))),
    cursorKeyPut: sp.input(operation66.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation66.PUT(input, operationContext(ctx.request, input, "/harness/cursor/key")))),
    cursorKeyDelete: sp.input(operation66.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation66.DELETE(input, operationContext(ctx.request, input, "/harness/cursor/key")))),
    defaultPut: sp.input(operation263.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation263.PUT(input, operationContext(ctx.request, input, "/harness/default")))),
    harnessesGet: sp.input(operation67.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation67.GET(input, operationContext(ctx.request, input, "/harness/harnesses")))),
    rateLimitsGet: sp.input(operation262.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation262.GET(input, operationContext(ctx.request, input, "/harness/rate-limits")))),
    rateLimitsPost: sp.input(operation262.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation262.POST(input, operationContext(ctx.request, input, "/harness/rate-limits")))),
    modelsGet: sp.input(operation68.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation68.GET(input, operationContext(ctx.request, input, "/harness/models")))),
    modelsCustomPost: sp.input(operation69.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation69.POST(input, operationContext(ctx.request, input, "/harness/models/custom")))),
    modelsCustomDelete: sp.input(operation69.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation69.DELETE(input, operationContext(ctx.request, input, "/harness/models/custom")))),
    modelsEnabledGet: sp.input(operation70.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation70.GET(input, operationContext(ctx.request, input, "/harness/models/enabled")))),
    modelsEnabledPut: sp.input(operation70.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation70.PUT(input, operationContext(ctx.request, input, "/harness/models/enabled")))),
    opencodeOauthPost: sp.input(operation71.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation71.POST(input, operationContext(ctx.request, input, "/harness/opencode/oauth")))),
    opencodeOperationsRetryPost: sp.input(operation72.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation72.POST(input, operationContext(ctx.request, input, "/harness/opencode/operations/[id]/retry")))),
    opencodeProvidersGet: sp.input(operation73.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation73.GET(input, operationContext(ctx.request, input, "/harness/opencode/providers")))),
    opencodeProvidersProviderIdGet: sp.input(operation74.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation74.GET(input, operationContext(ctx.request, input, "/harness/opencode/providers/[providerId]")))),
    opencodeProvidersProviderIdPut: sp.input(operation74.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation74.PUT(input, operationContext(ctx.request, input, "/harness/opencode/providers/[providerId]")))),
    opencodeProvidersProviderIdDelete: sp.input(operation74.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation74.DELETE(input, operationContext(ctx.request, input, "/harness/opencode/providers/[providerId]")))),
    skillsGlobalGet: p.input(operation75.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation75.GET(input, operationContext(ctx.request, input, "/harness/skills/global")))),
    skillsGlobalPut: p.input(operation75.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation75.PUT(input, operationContext(ctx.request, input, "/harness/skills/global")))),
    verifyPost: sp.input(operation76.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation76.POST(input, operationContext(ctx.request, input, "/harness/verify")))),
  }),
  heartbeat: router({
    list: p.input(operation77.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation77.GET(input, operationContext(ctx.request, input, "/heartbeat")))),
    replace: p.input(operation77.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation77.PUT(input, operationContext(ctx.request, input, "/heartbeat")))),
  }),
  imports: router({
    agentsGet: p.input(operation78.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation78.GET(input, operationContext(ctx.request, input, "/imports/agents")))),
    agentsPost: p.input(operation78.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation78.POST(input, operationContext(ctx.request, input, "/imports/agents")))),
    agentsRefreshPost: p.input(operation79.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation79.POST(input, operationContext(ctx.request, input, "/imports/agents/refresh")))),
  }),
  notifications: router({
    channelsGet: p.input(operation80.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation80.GET(input, operationContext(ctx.request, input, "/notifications/channels")))),
    channelsPost: p.input(operation80.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation80.POST(input, operationContext(ctx.request, input, "/notifications/channels")))),
    channelsPatch: p.input(operation81.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation81.PATCH(input, operationContext(ctx.request, input, "/notifications/channels/[id]")))),
    channelsDelete: p.input(operation81.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation81.DELETE(input, operationContext(ctx.request, input, "/notifications/channels/[id]")))),
    channelsTestPost: p.input(operation82.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation82.POST(input, operationContext(ctx.request, input, "/notifications/channels/[id]/test")))),
    deliveriesGet: p.input(operation83.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation83.GET(input, operationContext(ctx.request, input, "/notifications/deliveries")))),
    digestsGet: p.input(operation84.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation84.GET(input, operationContext(ctx.request, input, "/notifications/digests")))),
    digestsPatch: p.input(operation85.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation85.PATCH(input, operationContext(ctx.request, input, "/notifications/digests/[id]")))),
    telegramBotGet: p.input(operation86.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation86.GET(input, operationContext(ctx.request, input, "/notifications/telegram/bot")))),
    telegramChatsGet: p.input(operation87.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation87.GET(input, operationContext(ctx.request, input, "/notifications/telegram/chats")))),
    telegramClaimPost: p.input(operation88.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation88.POST(input, operationContext(ctx.request, input, "/notifications/telegram/claim")))),
    webPushSubscribePost: p.input(operation89.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation89.POST(input, operationContext(ctx.request, input, "/notifications/web-push/subscribe")))),
    webPushUnsubscribePost: p.input(operation90.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation90.POST(input, operationContext(ctx.request, input, "/notifications/web-push/unsubscribe")))),
    webPushStatusPost: p.input(operation91.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation91.POST(input, operationContext(ctx.request, input, "/notifications/web-push/status")))),
    webPushPublicKeyGet: p.input(operation92.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation92.GET(input, operationContext(ctx.request, input, "/notifications/web-push/public-key")))),
  }),
  onboarding: router({
    aboutSuggestionPost: p.input(operation93.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation93.POST(input, operationContext(ctx.request, input, "/onboarding/about-suggestion")))),
    areaSuggestionsPost: p.input(operation94.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation94.POST(input, operationContext(ctx.request, input, "/onboarding/area-suggestions")))),
  }),
  coordinatorChat: router({
    list: p.input(operation95.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation95.GET(input, operationContext(ctx.request, input, "/coordinator-chat")))),
    create: p.input(operation95.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation95.POST(input, operationContext(ctx.request, input, "/coordinator-chat")))),
    historyGet: sp.input(operation96.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation96.GET(input, operationContext(ctx.request, input, "/coordinator-chat/history")))),
    resumePost: p.input(operation97.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation97.POST(input, operationContext(ctx.request, input, "/coordinator-chat/resume")))),
  }),
  preview: router({
    settingsGet: sp.input(operation98.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation98.GET(input, operationContext(ctx.request, input, "/preview/settings")))),
    settingsPut: sp.input(operation98.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation98.PUT(input, operationContext(ctx.request, input, "/preview/settings")))),
    settingsTestPost: sp.input(operation99.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation99.POST(input, operationContext(ctx.request, input, "/preview/settings/test")))),
  }),
  recents: router({
    list: sp.input(operation100.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation100.GET(input, operationContext(ctx.request, input, "/recents")))),
  }),
  referenceFolders: router({
    list: sp.input(operation101.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation101.GET(input, operationContext(ctx.request, input, "/reference-folders")))),
    create: sp.input(operation101.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation101.POST(input, operationContext(ctx.request, input, "/reference-folders")))),
    get: sp.input(operation102.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation102.GET(input, operationContext(ctx.request, input, "/reference-folders/[id]")))),
    update: sp.input(operation102.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation102.PATCH(input, operationContext(ctx.request, input, "/reference-folders/[id]")))),
    archivePost: sp.input(operation103.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation103.POST(input, operationContext(ctx.request, input, "/reference-folders/[id]/archive")))),
    treeGet: sp.input(operation104.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation104.GET(input, operationContext(ctx.request, input, "/reference-folders/[id]/tree")))),
  }),
  runs: router({
    list: p.input(operation105.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation105.GET(input, operationContext(ctx.request, input, "/runs")))),
    get: p.input(operation106.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation106.GET(input, operationContext(ctx.request, input, "/runs/[id]")))),
    create: p.input(operation106.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation106.POST(input, operationContext(ctx.request, input, "/runs/[id]")))),
    observeGet: p.input(operation107.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation107.GET(input, operationContext(ctx.request, input, "/runs/[id]/observe")))),
    statsGet: p.input(operation108.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation108.GET(input, operationContext(ctx.request, input, "/runs/stats")))),
  }),
  search: router({
    list: sp.input(operation109.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation109.GET(input, operationContext(ctx.request, input, "/search")))),
  }),
  service: router({
    list: sp.input(operation110.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation110.GET(input, operationContext(ctx.request, input, "/service")))),
    awakeGet: p.input(operation111.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation111.GET(input, operationContext(ctx.request, input, "/service/awake")))),
    awakePatch: p.input(operation111.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation111.PATCH(input, operationContext(ctx.request, input, "/service/awake")))),
    environmentGet: p.input(operation112.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation112.GET(input, operationContext(ctx.request, input, "/service/environment")))),
    environmentPatch: p.input(operation112.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation112.PATCH(input, operationContext(ctx.request, input, "/service/environment")))),
    speechGet: p.input(operation113.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation113.GET(input, operationContext(ctx.request, input, "/service/speech")))),
    speechPost: p.input(operation113.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation113.POST(input, operationContext(ctx.request, input, "/service/speech")))),
    updatePost: sp.input(operation114.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation114.POST(input, operationContext(ctx.request, input, "/service/update")))),
    updatePolicyPatch: sp.input(operation115.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation115.PATCH(input, operationContext(ctx.request, input, "/service/update/policy")))),
    computerGet: p.input(operationServiceComputer.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operationServiceComputer.GET(input, operationContext(ctx.request, input, "/service/computer")))),
    holdingGet: p.input(operationServiceHolding.GETInput).query(async () => unwrapOperation(await operationServiceHolding.GET())),
    touchPost: sp.input(operationServiceTouch.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operationServiceTouch.POST(input, operationContext(ctx.request, input, "/service/touch")))),
    updateRollbackGet: p.input(operationServiceRollback.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operationServiceRollback.GET(input, operationContext(ctx.request, input, "/service/update/rollback")))),
  }),
  sessions: router({
    get: sp.input(operation116.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation116.GET(input, operationContext(ctx.request, input, "/sessions/[id]")))),
    update: sp.input(operation116.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation116.PATCH(input, operationContext(ctx.request, input, "/sessions/[id]")))),
    archivePost: sp.input(operation117.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation117.POST(input, operationContext(ctx.request, input, "/sessions/[id]/archive")))),
    autoMergePost: sharedActionProcedure('openAgentTerminal').input(operation118.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation118.POST(input, operationContext(ctx.request, input, "/sessions/[id]/auto-merge")))),
    backgroundTasksGet: sp.input(operation119.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation119.GET(input, operationContext(ctx.request, input, "/sessions/[id]/background-tasks")))),
    boardCardGet: sp.input(sessionBoardCard.GETInput).query(async ({ input, ctx }) => unwrapOperation(await sessionBoardCard.GET(input, operationContext(ctx.request, input, "/sessions/[id]/board-card")))),
    askPullsGet: sp.input(sessionAskPulls.GETInput).query(async ({ input, ctx }) => unwrapOperation(await sessionAskPulls.GET(input, operationContext(ctx.request, input, "/sessions/[id]/ask-pulls")))),
    settleAskPost: sp.input(sessionSettleAsk.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await sessionSettleAsk.POST(input, operationContext(ctx.request, input, "/sessions/[id]/settle-ask")))),
    planGet: sp.input(sessionPlan.GETInput).query(async ({ input, ctx }) => unwrapOperation(await sessionPlan.GET(input, operationContext(ctx.request, input, "/sessions/[id]/plan")))),
    closeChatPost: sp.input(operation120.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation120.POST(input, operationContext(ctx.request, input, "/sessions/[id]/close-chat")))),
    commitPost: sp.input(operation121.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation121.POST(input, operationContext(ctx.request, input, "/sessions/[id]/commit")))),
    continuePost: sp.input(operation122.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation122.POST(input, operationContext(ctx.request, input, "/sessions/[id]/continue")))),
    deliveriesGet: p.input(operation123.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation123.GET(input, operationContext(ctx.request, input, "/sessions/[id]/deliveries")))),
    deliveriesCancelEventIdPost: p.input(operation124.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation124.POST(input, operationContext(ctx.request, input, "/sessions/[id]/deliveries/[eventId]/cancel")))),
    diffGet: sp.input(operation125.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation125.GET(input, operationContext(ctx.request, input, "/sessions/[id]/diff")))),
    diffStatsGet: sp.input(operation126.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation126.GET(input, operationContext(ctx.request, input, "/sessions/[id]/diff-stats")))),
    dirPost: sharedActionProcedure('editAgentFolder').input(operation127.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation127.POST(input, operationContext(ctx.request, input, "/sessions/[id]/dir")))),
    dirDelete: sharedActionProcedure('editAgentFolder').input(operation127.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation127.DELETE(input, operationContext(ctx.request, input, "/sessions/[id]/dir")))),
    entitiesGet: sp.input(operation128.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation128.GET(input, operationContext(ctx.request, input, "/sessions/[id]/entities")))),
    eventsGet: sp.input(operation129.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation129.GET(input, operationContext(ctx.request, input, "/sessions/[id]/events")))),
    sharedScratchpadGet: sp.input(operationSharedPad.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operationSharedPad.GET(input, operationContext(ctx.request, input, "/sessions/[id]/shared-scratchpad")))),
    fileGet: sp.input(operation130.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation130.GET(input, operationContext(ctx.request, input, "/sessions/[id]/file")))),
    filePut: sp.input(operation130.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation130.PUT(input, operationContext(ctx.request, input, "/sessions/[id]/file")))),
    fileDelete: sp.input(operation130.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation130.DELETE(input, operationContext(ctx.request, input, "/sessions/[id]/file")))),
    fileCreatePost: sharedActionProcedure('editAgentFolder').input(operation131.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation131.POST(input, operationContext(ctx.request, input, "/sessions/[id]/file/create")))),
    fileRenamePost: sharedActionProcedure('editAgentFolder').input(operation132.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation132.POST(input, operationContext(ctx.request, input, "/sessions/[id]/file/rename")))),
    fileResolveConflictPost: sharedActionProcedure('editAgentFolder').input(operation133.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation133.POST(input, operationContext(ctx.request, input, "/sessions/[id]/file/resolve-conflict")))),
    helpWithErrorPost: sp.input(operation134.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation134.POST(input, operationContext(ctx.request, input, "/sessions/[id]/help-with-error")))),
    historyGet: sp.input(operation135.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation135.GET(input, operationContext(ctx.request, input, "/sessions/[id]/history")))),
    interruptPost: sp.input(operation136.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation136.POST(input, operationContext(ctx.request, input, "/sessions/[id]/interrupt")))),
    issuesGet: sharedActionProcedure('read').input(operation266.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation266.GET(input, operationContext(ctx.request, input, "/sessions/[id]/issues")))),
    mergePost: sharedActionProcedure('openAgentTerminal').input(operation137.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation137.POST(input, operationContext(ctx.request, input, "/sessions/[id]/merge")))),
    messagesPost: sp.input(operation138.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation138.POST(input, operationContext(ctx.request, input, "/sessions/[id]/messages")))),
    newChatPost: sp.input(operation139.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation139.POST(input, operationContext(ctx.request, input, "/sessions/[id]/new-chat")))),
    pendingInputGet: sp.input(operation140.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation140.GET(input, operationContext(ctx.request, input, "/sessions/[id]/pending-input")))),
    pendingInputRequestIdPost: sp.input(operation141.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation141.POST(input, operationContext(ctx.request, input, "/sessions/[id]/pending-input/[requestId]")))),
    pickerGet: sp.input(operation142.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation142.GET(input, operationContext(ctx.request, input, "/sessions/[id]/picker")))),
    pinPost: sp.input(operation143.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation143.POST(input, operationContext(ctx.request, input, "/sessions/[id]/pin")))),
    prGet: sp.input(operation144.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation144.GET(input, operationContext(ctx.request, input, "/sessions/[id]/pr")))),
    prPost: sp.input(operation144.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation144.POST(input, operationContext(ctx.request, input, "/sessions/[id]/pr")))),
    prSuggestionGet: sp.input(prSuggestion.GETInput).query(async ({ input, ctx }) => unwrapOperation(await prSuggestion.GET(input, operationContext(ctx.request, input, '/sessions/[id]/pr-suggestion')))),
    prLinkGet: sp.input(operation145.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation145.GET(input, operationContext(ctx.request, input, "/sessions/[id]/pr-link")))),
    prsGet: sharedActionProcedure('read').input(operation146.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation146.GET(input, operationContext(ctx.request, input, "/sessions/[id]/prs")))),
    pullBasePost: sp.input(operation147.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation147.POST(input, operationContext(ctx.request, input, "/sessions/[id]/pull-base")))),
    pullUpstreamPost: sp.input(operation148.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation148.POST(input, operationContext(ctx.request, input, "/sessions/[id]/pull-upstream")))),
    pushPost: sp.input(operation149.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation149.POST(input, operationContext(ctx.request, input, "/sessions/[id]/push")))),
    readPost: sp.input(operation150.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation150.POST(input, operationContext(ctx.request, input, "/sessions/[id]/read")))),
    reconcilePost: sp.input(operation151.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation151.POST(input, operationContext(ctx.request, input, "/sessions/[id]/reconcile")))),
    referenceFoldersGet: sp.input(operation152.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation152.GET(input, operationContext(ctx.request, input, "/sessions/[id]/reference-folders")))),
    referencesGet: sp.input(operation153.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation153.GET(input, operationContext(ctx.request, input, "/sessions/[id]/references")))),
    referencesPost: sp.input(operation153.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation153.POST(input, operationContext(ctx.request, input, "/sessions/[id]/references")))),
    referencesDelete: sp.input(operation153.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation153.DELETE(input, operationContext(ctx.request, input, "/sessions/[id]/references")))),
    resolveConflictsPost: sp.input(operation154.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation154.POST(input, operationContext(ctx.request, input, "/sessions/[id]/resolve-conflicts")))),
    restartPost: sharedActionProcedure('stopTurn').input(operation155.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation155.POST(input, operationContext(ctx.request, input, "/sessions/[id]/restart")))),
    resyncPost: p.input(operation156.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation156.POST(input, operationContext(ctx.request, input, "/sessions/[id]/resync")))),
    retrySetupPost: sp.input(operation157.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation157.POST(input, operationContext(ctx.request, input, "/sessions/[id]/retry-setup")))),
    retrySetupScriptPost: sp.input(operation158.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation158.POST(input, operationContext(ctx.request, input, "/sessions/[id]/retry-setup-script")))),
    reviewGet: p.input(operation159.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation159.GET(input, operationContext(ctx.request, input, "/sessions/[id]/review")))),
    reviewPost: p.input(operation159.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation159.POST(input, operationContext(ctx.request, input, "/sessions/[id]/review")))),
    reviewOpenPost: p.input(operation160.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation160.POST(input, operationContext(ctx.request, input, "/sessions/[id]/review/open")))),
    runtimeStatusGet: sp.input(operation161.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation161.GET(input, operationContext(ctx.request, input, "/sessions/[id]/runtime-status")))),
    slashCommandsGet: sp.input(operation163.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation163.GET(input, operationContext(ctx.request, input, "/sessions/[id]/slash-commands")))),
    statusGet: sp.input(operation164.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation164.GET(input, operationContext(ctx.request, input, "/sessions/[id]/status")))),
    takeOverImportPost: p.input(operation165.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation165.POST(input, operationContext(ctx.request, input, "/sessions/[id]/take-over-import")))),
    tasksStopTaskIdPost: sharedActionProcedure('stopTurn').input(operation166.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation166.POST(input, operationContext(ctx.request, input, "/sessions/[id]/tasks/[taskId]/stop")))),
    terminalsGet: sp.input(operation167.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation167.GET(input, operationContext(ctx.request, input, "/sessions/[id]/terminals")))),
    terminalsPost: sp.input(operation167.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation167.POST(input, operationContext(ctx.request, input, "/sessions/[id]/terminals")))),
    terminalsInputTerminalIdPost: sp.input(operation168.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation168.POST(input, operationContext(ctx.request, input, "/sessions/[id]/terminals/[terminalId]/input")))),
    terminalsResizeTerminalIdPost: sp.input(operation169.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation169.POST(input, operationContext(ctx.request, input, "/sessions/[id]/terminals/[terminalId]/resize")))),
    transferGet: p.input(operation170.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation170.GET(input, operationContext(ctx.request, input, "/sessions/[id]/transfer")))),
    transferPost: p.input(operation170.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation170.POST(input, operationContext(ctx.request, input, "/sessions/[id]/transfer")))),
    transferDeliverPost: p.input(operation171.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation171.POST(input, operationContext(ctx.request, input, "/sessions/[id]/transfer/deliver")))),
    transferFinishPost: p.input(operation172.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation172.POST(input, operationContext(ctx.request, input, "/sessions/[id]/transfer/finish")))),
    transferResumePost: p.input(operation173.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation173.POST(input, operationContext(ctx.request, input, "/sessions/[id]/transfer/resume")))),
    transferWorkingStateGet: p.input(operation174.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation174.GET(input, operationContext(ctx.request, input, "/sessions/[id]/transfer/working-state")))),
    treeGet: sp.input(operation175.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation175.GET(input, operationContext(ctx.request, input, "/sessions/[id]/tree")))),
    toolCallsGet: sp.input(operation269.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation269.GET(input, operationContext(ctx.request, input, "/sessions/[id]/tool-calls")))),
    unpinPost: sp.input(operation176.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation176.POST(input, operationContext(ctx.request, input, "/sessions/[id]/unpin")))),
    unreadPost: sp.input(operation177.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation177.POST(input, operationContext(ctx.request, input, "/sessions/[id]/unread")))),
    viewPost: sp.input(operation178.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation178.POST(input, operationContext(ctx.request, input, "/sessions/[id]/view")))),
    wipGet: sp.input(operation179.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation179.GET(input, operationContext(ctx.request, input, "/sessions/[id]/wip")))),
    wipPost: sp.input(operation179.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation179.POST(input, operationContext(ctx.request, input, "/sessions/[id]/wip")))),
    diffStatsPost: sharedActionProcedure('read').input(operation180.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation180.POST(input, operationContext(ctx.request, input, "/sessions/diff-stats")))),
    historyList: sp.input(operation181.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation181.GET(input, operationContext(ctx.request, input, "/sessions/history")))),
    needsReviewGet: sp.input(operation182.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation182.GET(input, operationContext(ctx.request, input, "/sessions/needs-review")))),
    pendingInputList: sharedActionProcedure('read').input(operation183.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation183.GET(input, operationContext(ctx.request, input, "/sessions/pending-input")))),
    railGet: sp.input(operation184.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation184.GET(input, operationContext(ctx.request, input, "/sessions/rail")))),
    searchGet: sp.input(operation185.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation185.GET(input, operationContext(ctx.request, input, "/sessions/search")))),
    terminalsTerminalIdGet: sp.input(operation249.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation249.GET(input, operationContext(ctx.request, input, "/sessions/[id]/terminals/[terminalId]")))),
    terminalsTerminalIdDelete: sp.input(operation249.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation249.DELETE(input, operationContext(ctx.request, input, "/sessions/[id]/terminals/[terminalId]")))),
    openGet: p.input(operation251.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation251.GET(input, operationContext(ctx.request, input, "/sessions/[id]/open")))),
    openPost: p.input(operation251.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation251.POST(input, operationContext(ctx.request, input, "/sessions/[id]/open")))),
  }),
  settings: router({
    baseUrlGet: p.input(operation186.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation186.GET(input, operationContext(ctx.request, input, "/settings/base-url")))),
    baseUrlPatch: p.input(operation186.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation186.PATCH(input, operationContext(ctx.request, input, "/settings/base-url")))),
    baseUrlDelete: p.input(operation186.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation186.DELETE(input, operationContext(ctx.request, input, "/settings/base-url")))),
    baseUrlAutoTunnelPost: p.input(operation187.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation187.POST(input, operationContext(ctx.request, input, "/settings/base-url/auto-tunnel")))),
    baseUrlBeamdPost: p.input(operation188.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation188.POST(input, operationContext(ctx.request, input, "/settings/base-url/beamd")))),
    baseUrlTunnelNamePost: p.input(operation189.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation189.POST(input, operationContext(ctx.request, input, "/settings/base-url/tunnel-name")))),
  }),
  skills: router({
    commands: sp.input(skillCommands.GETInput).query(async ({ input, ctx }) => unwrapOperation(await skillCommands.GET(input, operationContext(ctx.request, input, "/skills/commands")))),
    list: sp.input(operation190.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation190.GET(input, operationContext(ctx.request, input, "/skills")))),
    create: sp.input(operation190.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation190.POST(input, operationContext(ctx.request, input, "/skills")))),
    RefGet: sp.input(operation191.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation191.GET(input, operationContext(ctx.request, input, "/skills/[ref]")))),
    RefPut: sp.input(operation191.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation191.PUT(input, operationContext(ctx.request, input, "/skills/[ref]")))),
    RefDelete: sp.input(operation191.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation191.DELETE(input, operationContext(ctx.request, input, "/skills/[ref]")))),
    moveRefPost: sp.input(operation192.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation192.POST(input, operationContext(ctx.request, input, "/skills/[ref]/move")))),
    commitRefPost: sp.input(operation193.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation193.POST(input, operationContext(ctx.request, input, "/skills/[ref]/commit")))),
    // A supporting file's text for the editor's Files list (no REST route).
    fileRefGet: sp.input(operation265.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation265.GET(input, operationContext(ctx.request, input, "/skills/[ref]/file")))),
  }),
  stream: router({
    list: p.input(operation194.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation194.GET(input, operationContext(ctx.request, input, "/stream")))),
    create: p.input(operation194.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation194.POST(input, operationContext(ctx.request, input, "/stream")))),
    update: p.input(operation195.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation195.PATCH(input, operationContext(ctx.request, input, "/stream/[id]")))),
    dismissPost: p.input(operation196.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation196.POST(input, operationContext(ctx.request, input, "/stream/[id]/dismiss")))),
    reopenPost: p.input(operation197.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation197.POST(input, operationContext(ctx.request, input, "/stream/[id]/reopen")))),
    retryPost: p.input(operation198.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation198.POST(input, operationContext(ctx.request, input, "/stream/[id]/retry")))),
    autonomyGet: p.input(operation199.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation199.GET(input, operationContext(ctx.request, input, "/stream/autonomy")))),
    autonomyPut: p.input(operation199.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation199.PUT(input, operationContext(ctx.request, input, "/stream/autonomy")))),
    decisionsGet: p.input(operation200.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation200.GET(input, operationContext(ctx.request, input, "/stream/decisions")))),
    decisionsPost: p.input(operation200.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation200.POST(input, operationContext(ctx.request, input, "/stream/decisions")))),
    decisionsAcceptPost: p.input(operation201.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation201.POST(input, operationContext(ctx.request, input, "/stream/decisions/[id]/accept")))),
    decisionsCorrectPost: p.input(operation202.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation202.POST(input, operationContext(ctx.request, input, "/stream/decisions/[id]/correct")))),
    decisionsUndoPost: p.input(operation203.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation203.POST(input, operationContext(ctx.request, input, "/stream/decisions/[id]/undo")))),
    passesGet: p.input(operation204.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation204.GET(input, operationContext(ctx.request, input, "/stream/passes")))),
    passesSeenPost: p.input(operation205.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation205.POST(input, operationContext(ctx.request, input, "/stream/passes/[id]/seen")))),
    triagePost: p.input(operation206.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation206.POST(input, operationContext(ctx.request, input, "/stream/triage")))),
  }),
  system: router({
    hostInfoGet: p.input(operation207.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation207.GET(input, operationContext(ctx.request, input, "/system/host-info")))),
  }),
  triggers: router({
    list: p.input(operation209.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation209.GET(input, operationContext(ctx.request, input, "/triggers")))),
    create: p.input(operation209.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation209.POST(input, operationContext(ctx.request, input, "/triggers")))),
    get: p.input(operation210.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation210.GET(input, operationContext(ctx.request, input, "/triggers/[id]")))),
    update: p.input(operation210.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation210.PATCH(input, operationContext(ctx.request, input, "/triggers/[id]")))),
    delete: p.input(operation210.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation210.DELETE(input, operationContext(ctx.request, input, "/triggers/[id]")))),
    action: p.input(operation210.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation210.POST(input, operationContext(ctx.request, input, "/triggers/[id]")))),
  }),
  userState: router({
    list: sp.input(operation211.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation211.GET(input, operationContext(ctx.request, input, "/user-state")))),
    update: sp.input(operation211.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation211.PATCH(input, operationContext(ctx.request, input, "/user-state")))),
  }),
  workspaces: router({
    launchPicker: sp.input(launchPicker.GETInput).query(async ({ input, ctx }) => unwrapOperation(await launchPicker.GET(input, operationContext(ctx.request, input, "/workspaces/picker")))),
    list: sp.input(operation212.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation212.GET(input, operationContext(ctx.request, input, "/workspaces")))),
    create: sp.input(operation212.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation212.POST(input, operationContext(ctx.request, input, "/workspaces")))),
    newFolderGet: sp.input(operation268.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation268.GET(input, operationContext(ctx.request, input, "/workspaces/new-folder")))),
    treeGet: sp.input(operation213.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation213.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/tree")))),
    fileGet: sp.input(operation214.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation214.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/file")))),
    filePut: sp.input(operation214.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation214.PUT(input, operationContext(ctx.request, input, "/workspaces/[id]/file")))),
    fileDelete: sp.input(operation214.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation214.DELETE(input, operationContext(ctx.request, input, "/workspaces/[id]/file")))),
    terminalsGet: sp.input(operation215.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation215.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/terminals")))),
    terminalsPost: sp.input(operation215.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation215.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/terminals")))),
    terminalsInputTerminalIdPost: sp.input(operation216.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation216.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/terminals/[terminalId]/input")))),
    terminalsResizeTerminalIdPost: sp.input(operation217.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation217.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/terminals/[terminalId]/resize")))),
    archivePost: sp.input(operation218.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation218.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/archive")))),
    fileCreatePost: sharedActionProcedure('editAgentFolder').input(operation219.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation219.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/file/create")))),
    fileRenamePost: sharedActionProcedure('editAgentFolder').input(operation220.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation220.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/file/rename")))),
    dirPost: sharedActionProcedure('editAgentFolder').input(operation221.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation221.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/dir")))),
    dirDelete: sharedActionProcedure('editAgentFolder').input(operation221.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation221.DELETE(input, operationContext(ctx.request, input, "/workspaces/[id]/dir")))),
    fileResolveConflictPost: sharedActionProcedure('editAgentFolder').input(operation222.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation222.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/file/resolve-conflict")))),
    previewsGet: sp.input(operation223.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation223.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/previews")))),
    get: sp.input(operation224.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation224.GET(input, operationContext(ctx.request, input, "/workspaces/[id]")))),
    update: sp.input(operation224.PATCHInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation224.PATCH(input, operationContext(ctx.request, input, "/workspaces/[id]")))),
    baseStatusGet: sharedActionProcedure('read').input(operation225.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation225.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/base-status")))),
    branchesGet: sharedActionProcedure('read').input(operation226.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation226.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/branches")))),
    chatGet: sp.input(operation227.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation227.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/chat")))),
    chatNewPost: sp.input(operation228.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation228.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/chat/new")))),
    chatHistoryGet: sp.input(operation229.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation229.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/chat/history")))),
    chatResumePost: sp.input(operation230.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation230.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/chat/resume")))),
    integrationScopesPut: p.input(operation231.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation231.PUT(input, operationContext(ctx.request, input, "/workspaces/[id]/integration-scopes")))),
    foldersGet: sp.input(operation232.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation232.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/folders")))),
    foldersPost: sp.input(operation232.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation232.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/folders")))),
    foldersPrimaryPost: sp.input(operation267.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation267.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/folders/primary")))),
    foldersDeviceIdPut: sp.input(operation233.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation233.PUT(input, operationContext(ctx.request, input, "/workspaces/[id]/folders/[deviceId]")))),
    foldersDeviceIdDelete: sp.input(operation233.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation233.DELETE(input, operationContext(ctx.request, input, "/workspaces/[id]/folders/[deviceId]")))),
    foldersLinkedDeviceIdReferenceFolderIdPut: sp.input(operation234.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation234.PUT(input, operationContext(ctx.request, input, "/workspaces/[id]/folders/[deviceId]/linked/[referenceFolderId]")))),
    githubIssuesGet: sharedActionProcedure('read').input(operation235.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation235.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/github/issues")))),
    githubIssuesNumberGet: sharedActionProcedure('read').input(operation236.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation236.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/github/issues/[number]")))),
    githubPrsGet: sharedActionProcedure('read').input(operation237.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation237.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/github/prs")))),
    githubPrsNumberGet: sharedActionProcedure('read').input(operation238.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation238.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/github/prs/[number]")))),
    previewRestoreSetPost: sp.input(operation239.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation239.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/preview/restore-set")))),
    pullBasePost: sharedActionProcedure('editAgentFolder').input(operation240.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation240.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/pull-base")))),
    referencedByGet: sp.input(operation241.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation241.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/referenced-by")))),
    runOnGet: sp.input(operation242.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation242.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/run-on")))),
    runOnPut: p.input(operation242.PUTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation242.PUT(input, operationContext(ctx.request, input, "/workspaces/[id]/run-on")))),
    sessionsGet: sp.input(operation243.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation243.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/sessions")))),
    sessionsPost: sp.input(operation243.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation243.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/sessions")))),
    setupsGet: p.input(operation244.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation244.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/setups")))),
    setupsPost: p.input(operation244.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation244.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/setups")))),
    tasksGet: sp.input(operation245.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation245.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/tasks")))),
    detectStackPost: sp.input(operation246.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation246.POST(input, operationContext(ctx.request, input, "/workspaces/detect-stack")))),
    previewFiles: sp.input(operation247.POSTInput).query(async ({ input, ctx }) => unwrapOperation(await operation247.POST(input, operationContext(ctx.request, input, "/workspaces/preview-files")))),
    previewFilesPost: sp.input(operation247.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation247.POST(input, operationContext(ctx.request, input, "/workspaces/preview-files")))),
    reorderPost: p.input(operation248.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation248.POST(input, operationContext(ctx.request, input, "/workspaces/reorder")))),
    terminalsTerminalIdGet: sp.input(operation250.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation250.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/terminals/[terminalId]")))),
    terminalsTerminalIdDelete: sp.input(operation250.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation250.DELETE(input, operationContext(ctx.request, input, "/workspaces/[id]/terminals/[terminalId]")))),
    openGet: p.input(operation252.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation252.GET(input, operationContext(ctx.request, input, "/workspaces/[id]/open")))),
    openPost: p.input(operation252.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation252.POST(input, operationContext(ctx.request, input, "/workspaces/[id]/open")))),
  }),
  transcribe: router({
    status: sp.input(operation253.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation253.GET(input, operationContext(ctx.request, input, "/transcribe")))),
  }),
  dev: router({
    scratch: p.input(operation254.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation254.GET(input, operationContext(ctx.request, input, "/dev/sessions/scratch")))),
    inject: p.input(operation255.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation255.POST(input, operationContext(ctx.request, input, "/dev/sessions/[id]/inject")))),
  }),
  desktop: router({
    cancelOAuth: p.input(operation256.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation256.POST(input, operationContext(ctx.request, input, "/desktop/oauth/cancel")))),
  }),
  home: router({
    info: p.input(operation257.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation257.GET(input, operationContext(ctx.request, input, "/home")))),
    terminalsGet: p.input(operation258.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation258.GET(input, operationContext(ctx.request, input, "/home/terminals")))),
    terminalsPost: p.input(operation258.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation258.POST(input, operationContext(ctx.request, input, "/home/terminals")))),
    terminalsTerminalIdGet: p.input(operation259.GETInput).query(async ({ input, ctx }) => unwrapOperation(await operation259.GET(input, operationContext(ctx.request, input, "/home/terminals/[terminalId]")))),
    terminalsTerminalIdDelete: p.input(operation259.DELETEInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation259.DELETE(input, operationContext(ctx.request, input, "/home/terminals/[terminalId]")))),
    terminalsInputTerminalIdPost: p.input(operation260.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation260.POST(input, operationContext(ctx.request, input, "/home/terminals/[terminalId]/input")))),
    terminalsResizeTerminalIdPost: p.input(operation261.POSTInput).mutation(async ({ input, ctx }) => unwrapOperation(await operation261.POST(input, operationContext(ctx.request, input, "/home/terminals/[terminalId]/resize")))),
  }),
};

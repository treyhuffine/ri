import { withCompression } from '@/lib/api/compression';
import { answerSignIns, followSignIns } from '@/lib/browser/sign-ins/serve';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = followSignIns;
export const POST = withCompression(answerSignIns);

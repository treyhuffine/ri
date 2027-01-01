/**
 * The mode this server runs in, and the settings a checkout keeps in `.env`
 * files. Imported first, since the modules after it read both as they load.
 * What's already set wins, then the earlier file.
 */
import fs from 'node:fs';

const mode = process.env.RI_DESKTOP_MODE === 'development' ? 'development' : 'production';
Object.assign(process.env, { NODE_ENV: mode });
for (const file of [`.env.${mode}.local`, '.env.local', `.env.${mode}`, '.env']) {
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

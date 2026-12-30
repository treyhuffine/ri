import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['desktop/main.ts', 'desktop/backend.ts', 'desktop/preload.ts', 'desktop/team-navigation.ts', 'desktop/local-preload.ts', 'desktop/find-preload.ts', 'desktop/page-preload.ts', 'desktop/maintenance-preload.ts', 'desktop/inspect-installation.ts', 'desktop/connection-setup-entry.ts', 'desktop/companion-preload.ts'],
  outDir: 'dist/desktop',
  format: ['cjs'],
  outExtension: () => ({ js: '.cjs' }),
  target: 'node22',
  clean: true,
  splitting: false,
  shims: true,
  external: ['electron'],
  // `node:sqlite` has no other name, so without its prefix the app looks for a package and fails.
  removeNodeProtocol: false,
  noExternal: [/^@integrations\/engine(?:\/.*)?$/, /^@ri\/mcp-apps-host(?:\/.*)?$/, 'electron-updater', 'zod'],
  tsconfig: 'tsconfig.json',
});

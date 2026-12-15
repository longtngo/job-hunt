const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { execSync } = require('child_process');
const { readFileSync } = require('fs');
const { DefinePlugin } = require('webpack');
const { isAbsolute, join, relative } = require('path');

// Baked into the bundle for /api/health. Read once at config load, so `nx serve` watch keeps the HEAD it started on;
// api:build's inputs (project.json) carry the version and HEAD so Nx never restores a stale bake.
// An unavailable git leaves the commit at 'dev'.
const commit = (() => {
  try { return execSync('git rev-parse --short HEAD', { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'dev'; }
})();

const outputPath = join(__dirname, '../../dist/apps/api');

module.exports = {
  output: {
    path: outputPath,
    clean: true,
    // Source map paths relative to the output folder, so stacks name the checkout
    // that runs the build even when the Nx cache restored one built in another checkout.
    ...(process.env.NODE_ENV !== 'production' && {
      devtoolModuleFilenameTemplate: ({ absoluteResourcePath: file }) =>
        isAbsolute(file) ? relative(outputPath, file) : file,
    }),
  },
  plugins: [
    new DefinePlugin({
      'process.env.JH_VERSION': JSON.stringify(JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')).version),
      'process.env.JH_COMMIT': JSON.stringify(commit),
    }),
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/main.ts',
      tsConfig: './tsconfig.app.json',
      assets: ['./src/assets', { input: './drizzle', glob: '**/*', output: 'drizzle' }],
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: true,
      sourceMap: true,
    }),
  ],
};

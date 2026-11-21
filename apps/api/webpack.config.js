const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { isAbsolute, join, relative } = require('path');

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

import { createRequire } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';

const apiRoot = join(import.meta.dirname, '..');
const req = createRequire(import.meta.url);
// Nx's plugin reads Nx's cached project graph when it is built, which only an nx run leaves behind; these tests read the
// output paths alone, so a stand-in plugin lets plain vitest load the config.
req.cache[req.resolve('@nx/webpack/app-plugin', { paths: [apiRoot] })] = { exports: { NxAppWebpackPlugin: class {} } } as NodeJS.Module;
const config = req(join(apiRoot, 'webpack.config.js')) as {
  output: {
    path: string;
    devtoolModuleFilenameTemplate: (info: { absoluteResourcePath: string }) => string;
  };
};

describe('api webpack source map paths', () => {
  const template = config.output.devtoolModuleFilenameTemplate;

  it('names a source relative to the output folder, so a cached build from another checkout maps to this one', () => {
    const file = join(apiRoot, 'src/config.ts');
    const source = template({ absoluteResourcePath: file });
    expect(isAbsolute(source)).toBe(false);
    expect(source).toBe('../../../apps/api/src/config.ts');
    expect(resolve(config.output.path, source)).toBe(file);
  });

  it('keeps a module that is not a file as webpack names it', () => {
    const external = 'external commonjs "@nestjs/common"';
    expect(template({ absoluteResourcePath: external })).toBe(external);
  });
});

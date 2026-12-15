// Lets Node run the repository's TypeScript sources as they are: a relative `./x.js` import that has no `.js` file
// resolves to `./x.ts`, as the bundler resolves it. Used with `--experimental-transform-types`.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && specifier.endsWith(".js")) return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      throw error;
    }
  },
});

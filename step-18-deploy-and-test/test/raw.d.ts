// Lets a test read a file as plain text, with: import text from "./file?raw".
declare module "*?raw" {
  const text: string;
  export default text;
}

// Lets a test read every file that matches a pattern, as the test runner
// (Vite) allows. data-matrix.test.ts uses it to read the server's own code.
interface ImportMeta {
  glob<Module>(pattern: string, options: { query: string; import: string; eager: true }): Record<string, Module>;
}

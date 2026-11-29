// Lets a test read a file as plain text, with: import text from "./file?raw".
declare module "*?raw" {
  const text: string;
  export default text;
}

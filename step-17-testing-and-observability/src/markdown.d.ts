// A Markdown file that the bundler hands to the code as text (see the "rules" in wrangler.jsonc).
declare module "*.md" {
  const text: string;
  export default text;
}

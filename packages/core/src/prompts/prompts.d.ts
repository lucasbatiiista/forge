/* prompts are markdown files imported as text (Bun embeds them in the compiled binary) */
declare module "*.md" {
  const text: string;
  export default text;
}

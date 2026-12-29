/* one line of markdown as text */
export const plainLine = (s: string) =>
  s
    .replace(/^\s*(?:#{1,6} |> ?|[-*+] (?:\[[ xX]\] )?|\d+\. )/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
    .trim();

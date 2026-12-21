export function parseUncommittedPaths(output: string): string[] {
  const tokens = output.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const token = tokens[index]!;
    if (token.length < 4 || token[2] !== " ")
      throw new Error("git status の結果を読み取れませんでした");
    paths.push(token.slice(3));
    if (/[RC]/.test(token.slice(0, 2))) index += 1;
  }
  return [...new Set(paths)].sort();
}

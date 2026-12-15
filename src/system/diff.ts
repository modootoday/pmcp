// A line diff for the operator to read before install writes: the changed region of each file
// between their common head and tail, which is what a reviewer needs for rendered config.
export function lineDiff(
  path: string,
  before: string | null,
  after: string,
): string[] {
  if (before === after) return [];
  const head = [`--- ${before === null ? "/dev/null" : path}`, `+++ ${path}`];
  const old = before === null ? [] : before.split("\n");
  const now = after.split("\n");
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start])
    start += 1;
  let endOld = old.length;
  let endNow = now.length;
  while (
    endOld > start &&
    endNow > start &&
    old[endOld - 1] === now[endNow - 1]
  ) {
    endOld -= 1;
    endNow -= 1;
  }
  return [
    ...head,
    `@@ line ${start + 1} @@`,
    ...old.slice(start, endOld).map((line) => `-${line}`),
    ...now.slice(start, endNow).map((line) => `+${line}`),
  ];
}

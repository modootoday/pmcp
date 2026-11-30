export const NOTE_MAX = 120;

// One plain line: the command is the project's own, but its output still lands in a terminal.
export function noteOf(output: string): string {
  const first = output.split(/\r?\n/u).find((line) => line.trim() !== "") ?? "";
  const plain = first
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return plain.length > NOTE_MAX ? `${plain.slice(0, NOTE_MAX - 1)}…` : plain;
}

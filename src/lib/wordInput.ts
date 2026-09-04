export function parseWordListInput(value: string): string[] {
  return Array.from(new Set(
    value
      .split(/[\s,，、;；]+/)
      .map((text) => text.trim().toLocaleLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9'-]/g, ""))
      .filter(Boolean),
  ));
}

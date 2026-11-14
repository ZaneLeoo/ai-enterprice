/** Generated files can carry stray spacing ("通知（通用草稿） .docx"); keep names readable. */
export function displayFileName(name: string) {
  return name
    .replace(/\s+\./g, ".")
    .replace(/\s{2,}/g, " ")
    .trim();
}

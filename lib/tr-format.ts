// Turkish decimal formatting for user-visible text: ondalık ayracı virgüldür (12,5 °C).
// Never use for ids, URLs, SVG path data or transform attributes (those need ".").
export function formatDecimalTr(value: number, digits: number): string {
  return value.toFixed(digits).replace(".", ",");
}

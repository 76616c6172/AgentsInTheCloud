export function orderedDestinations<T>(items: Iterable<T>, available?: (item: T) => boolean): T[] {
  const order = [...new Set(items)];
  return available ? order.filter(available) : order;
}

export function adjacentDestination<T>(items: readonly T[], current: T | undefined, direction: -1 | 1): T | undefined {
  const index = current === undefined ? -1 : items.indexOf(current);
  if (index === -1) return direction === 1 ? items[0] : items.at(-1);
  return items[(index + direction + items.length) % items.length];
}

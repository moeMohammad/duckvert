// Moving an item in a list by keyboard or drag; indices out of range leave the list as it is.
export function moveItem<T>(list: readonly T[], index: number, move: 'up' | 'down' | number): T[] {
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return [...list];
  let to: number;
  if (typeof move === 'number') to = move;
  else if (move === 'up') to = index - 1;
  else to = index + 1;
  if (!Number.isInteger(to) || to < 0 || to >= list.length || to === index) return [...list];
  const out = [...list];
  const [item] = out.splice(index, 1);
  out.splice(to, 0, item as T);
  return out;
}

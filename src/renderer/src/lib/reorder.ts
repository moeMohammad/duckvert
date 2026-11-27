// Moving an item in a list by keyboard or drag; indices out of range leave the list as it is.
export type Move = 'up' | 'down' | 'first' | 'last';

export function moveItem<T>(list: readonly T[], index: number, move: Move | number): T[] {
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return [...list];
  let to: number;
  if (typeof move === 'number') to = move;
  else if (move === 'up') to = index - 1;
  else if (move === 'down') to = index + 1;
  else if (move === 'first') to = 0;
  else to = list.length - 1;
  if (!Number.isInteger(to) || to < 0 || to >= list.length || to === index) return [...list];
  const out = [...list];
  const [item] = out.splice(index, 1);
  out.splice(to, 0, item as T);
  return out;
}

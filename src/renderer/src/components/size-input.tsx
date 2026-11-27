import { useEffect, useId, useState } from 'react';
import { parseSize, sizeText } from '../lib/format.ts';

const PRESETS = [10, 25, 50, 100].map((mb) => mb * 1024 * 1024);

export function SizeInput({
  label,
  value,
  onChange,
  help,
}: {
  label: string;
  value: number | null;
  onChange(value: number | null): void;
  help?: string;
}) {
  const id = useId();
  const [text, setText] = useState(value === null ? '' : sizeText(value));
  const [error, setError] = useState(false);
  useEffect(() => {
    setText(value === null ? '' : sizeText(value));
  }, [value]);
  const commit = (t: string) => {
    if (t.trim() === '') {
      setError(false);
      onChange(null);
      return;
    }
    const bytes = parseSize(t);
    setError(bytes === null);
    if (bytes !== null) onChange(bytes);
  };
  return (
    <div className="field size-field">
      <label htmlFor={id}>{label}</label>
      <div className="size-row">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          placeholder="No limit"
          value={text}
          aria-invalid={error}
          aria-describedby={error ? `${id}-err` : undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
          }}
        />
        <select
          aria-label={`${label} presets`}
          value=""
          onChange={(e) => {
            const v = Number(e.target.value);
            if (v > 0) onChange(v);
            if (e.target.value === 'none') onChange(null);
          }}
        >
          <option value="">Presets</option>
          <option value="none">No limit</option>
          {PRESETS.map((p) => (
            <option key={p} value={p}>
              {sizeText(p)}
            </option>
          ))}
        </select>
      </div>
      {error && (
        <p id={`${id}-err`} className="field-error">
          Enter a size like 25 MB or 800 KB.
        </p>
      )}
      {help && <p className="field-help">{help}</p>}
    </div>
  );
}

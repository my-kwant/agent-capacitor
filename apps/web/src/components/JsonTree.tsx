// A value as a folding tree: levels below the third start folded.

export function JsonTree({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || typeof value !== 'object') {
    const kind = typeof value === 'string' ? 's' : typeof value === 'number' ? 'n' : 'b';
    return <span className={kind}>{JSON.stringify(value)}</span>;
  }
  const isList = Array.isArray(value);
  const entries: Array<[string | number, unknown]> = isList ? value.map((v, i) => [i, v]) : Object.entries(value);
  return (
    <details open={depth < 3}>
      <summary>{isList ? `[${entries.length}]` : `{${entries.length}}`}</summary>
      {entries.map(([key, child]) => (
        <div className="row" key={key}>
          {!isList && (
            <>
              <span className="k">{key}</span>:{' '}
            </>
          )}
          <JsonTree value={child} depth={depth + 1} />
        </div>
      ))}
    </details>
  );
}

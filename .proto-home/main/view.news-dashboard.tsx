export default function View({ latest }: ViewProps) {
  if (!latest) return <div style={{ fontFamily: 'monospace', color: '#ddd', padding: '8px' }}>loading…</div>;
  const groups = [
    { key: 'politics', label: 'Politics', articles: latest.politics },
    { key: 'technology', label: 'Technology', articles: latest.technology },
    { key: 'science', label: 'Science', articles: latest.science },
  ];
  return (
    <div style={{ fontFamily: 'monospace', color: '#ddd', padding: '8px' }}>
      <div style={{ marginBottom: 10 }}>Latest news — politics, technology, science</div>
      {groups.map((g) => (
        <div key={g.key} style={{ marginBottom: 12 }}>
          <div style={{ marginBottom: 6, fontWeight: 700, color: '#9de' }}>{g.label}</div>
          {g.articles.map((a, i) => (
            <div key={i} style={{ marginBottom: 6 }}>
              <div style={{ marginBottom: 2 }}>{a.title}</div>
              <div style={{ fontSize: '12px', color: '#69a' }}>{a.snippets[0]}</div>
              <a href={a.url} style={{ fontSize: '12px', color: '#58c' }}>{a.url}</a>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
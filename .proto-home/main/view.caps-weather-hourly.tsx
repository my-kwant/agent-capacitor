export default function View({ latest }: ViewProps) {
  if (!latest || latest.hours.length === 0) return <div>loading…</div>;
  return <div style={{ fontFamily: 'monospace', color: '#ddd', padding: '8px' }}>
    <div style={{ marginBottom: 8 }}>Brooklyn hourly forecast</div>
    {latest.hours.map((h) =>
      <div key={h.time} style={{ marginBottom: 4 }}>
        {h.time} — {h.temperatureC}°C, humidity {h.humidityPercent}%, wind {h.windKmh} km/h, rain {h.rainChancePercent}%
      </div>
    )}
  </div>;
}
export function Progress({ text, percent }: { text?: string; percent?: number }) {
  const determinate = percent !== undefined;
  return (
    <div className="progress">
      <div className="progress-track">
        <div
          className={`progress-bar${determinate ? ' is-determinate' : ''}`}
          role={determinate ? 'progressbar' : undefined}
          aria-valuemin={determinate ? 0 : undefined}
          aria-valuemax={determinate ? 100 : undefined}
          aria-valuenow={percent}
          style={determinate ? { width: `${Math.max(2, percent)}%` } : undefined}
        />
      </div>
      {text ? <p className="progress-text">{text}</p> : null}
    </div>
  );
}

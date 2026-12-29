/* Solid monochrome hammer, drawn here because lucide has outline icons only. Exploration: may become the logo file later. */
export function ForgeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="4.6 2.1 19 17.3" fill="currentColor" className={className} aria-hidden="true">
      <g id="forge-mark">
        <g transform="rotate(45 12 12) translate(12 12) scale(0.92) translate(-12 -12)">
          <rect x="10.5" y="8.5" width="3" height="14" rx="1.5" />
          <path
            transform="translate(24 0) scale(-1 1)"
            d="M4 3.5a1 1 0 0 1 1-1h3v1h8.5L20 5v3l-3.5 1.5H8v1H5a1 1 0 0 1-1-1z"
          />
        </g>
      </g>
    </svg>
  );
}

// The three labels on the shopfront double as controls for the working examples.
export function Calendar() {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 58" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
      <g transform="rotate(-8 32 29)">
        <rect x="11" y="12" width="46" height="41" rx="5" fill="currentColor" />
        <rect x="7" y="9" width="46" height="41" rx="5" fill="#fff6e2" />
        <path d="M7 21V14q0-5 5-5h36q5 0 5 5v7Z" fill="#b9c9f0" />
        <path d="M19 5v9M41 5v9" strokeWidth="4" />
        <path d="M16 29h3m8 0h3m-14 9h3m8 0h3" strokeWidth="3.5" />
        <circle cx="42" cy="36" r="7" fill="#f4550b" stroke="none" />
      </g>
    </svg>
  );
}

export function Lunch() {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 58" fill="#fff6e2" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
      <circle cx="32" cy="30" r="21" fill="currentColor" />
      <circle cx="31" cy="28" r="21" />
      <circle cx="31" cy="28" r="16" strokeWidth="1.5" />
      <path d="M23 19c6-5 8 1 13 0 9-2 12 10 5 13-7 3-5 10-13 9s-13-15-5-22Z" fill="#ffddc6" strokeWidth="1.5" />
      <circle cx="30" cy="28" r="6.5" fill="#f4550b" stroke="none" />
      <path d="M1 10v12q3.5 5 7 0V10M4.5 10v39M59 49V9q-5 6-5 20h5" />
    </svg>
  );
}

export function Parcel() {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 58" fill="#fff6e2" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
      <path d="m6 16 26-11 26 9v29L32 54 6 43Z" />
      <path d="m6 16 26 10v28L6 43Z" fill="#e2edca" />
      <path d="M32 54V26l26-12v29Z" fill="#186140" />
      <path d="m15 12 26 10v10l8-4V18L23 9Z" fill="#f4550b" strokeWidth="1.7" />
      <path d="m12 32 13 5v9l-13-5Z" strokeWidth="1.5" />
      <path d="m39 45 12-5" />
    </svg>
  );
}

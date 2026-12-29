import { useState } from "react";
import type { AppSummary } from "../../../packages/core/src/index.js";

export function Poster({ app }: { app: AppSummary }) {
  const [broken, setBroken] = useState(false);
  if (!app.hasCover || broken) return <Cover slug={app.slug} />;
  return (
    <img
      className="cover"
      alt=""
      loading="lazy"
      decoding="async"
      src={`/api/apps/${encodeURIComponent(app.slug)}/cover/${encodeURIComponent(app.revisionId)}`}
      onError={() => setBroken(true)}
    />
  );
}

const series = (count: number) => Array.from({ length: count }, (_, i) => i);

function Treasury() {
  return (
    <>
      <rect width="480" height="300" fill="#d2eee3" />
      <circle cx="383" cy="72" r="44" fill="#f3b443" />
      <path d="M0 214 126 116l116 61L374 93l106 37v170H0" fill="#8bd3b2" />
      <path d="M0 245 126 191l107 38 138-63 109 36v98H0" fill="#47ac8a" />
      <g transform="translate(82 62) rotate(-8 140 92)">
        <rect x="4" y="12" width="298" height="182" rx="18" fill="#063e38" />
        <rect width="298" height="182" rx="18" fill="#fbf8dc" />
        <rect x="17" y="17" width="264" height="148" rx="10" stroke="#77b39c" strokeWidth="3" fill="none" />
        <g fill="#095746">
          {series(5).map(i => <rect key={i} x={46 + 43 * i} y={[112, 90, 100, 64, 42][i]} width="29"
            height={[28, 50, 40, 76, 98][i]} rx="4" />)}
        </g>
      </g>
      <g transform="translate(346 218) rotate(12)">
        <circle cy="6" r="49" fill="#bd7118" />
        <circle r="49" fill="#ffca59" />
        <circle r="40" fill="none" stroke="#df952c" strokeWidth="3" />
        <path d="M16-21a24 24 0 1 0 0 42M-26-6H6M-26 6H2" fill="none" stroke="#965215" strokeWidth="7" strokeLinecap="round" />
      </g>
    </>
  );
}

function Folders() {
  return (
    <>
      <rect width="480" height="300" fill="#efe9d9" />
      {["#374f52", "#efb653", "#e64f27"].map((fill, i) => (
        <g key={fill} transform={`translate(${72 + 47 * i} ${46 + 18 * i}) rotate(${-14 + 10 * i} 117 85)`}>
          <path fill="#342719" opacity=".14" d="M5 38h232v137H5Z"/>
          <path fill={fill} d="M0 10Q0 0 10 0H82L106 24H222Q232 24 232 34V164H0Z" />
          <path fill="#fffdf5" d="M10 30h212v110H10z"/>
          <path fill={fill} d="M-5 56Q-6 44 6 44H228Q240 44 238 56L232 164H0Z"/>
          <rect x="14" y="62" width="97" height="40" fill="#fffae9" rx="3" />
          <path d="M24 75H96M24 88H72" stroke="#483e31" strokeWidth="4" />
          <circle cx="188" cy="121" r="20" fill="#ffefc9" />
          <path d="M188 108v26m-13-13h26m-22-9 18 18m0-18-18 18" stroke={fill} strokeWidth="4" />
        </g>
      ))}
    </>
  );
}

function Shop() {
  return (
    <>
      <rect width="480" height="300" fill="#ffe2c4" />
      <path d="M0 238h480v62H0z" fill="#fac79d" />
      <g fill="#283893">
        <path d="M101 69h278v181H101z" />
        <path d="M81 242h318v17H81z" />
      </g>
      <path fill="#fff5df" d="M123 124h152v99H123zM292 124h65v118h-65z" />
      <path fill="#2a3c95" d="M301 134h46v64h-46z" />
      <g fill="#fb5c26">
        <path d="M98 53h284l24 44H74z" />
        {series(7).map(i => <path key={i} d={`M${74 + i * (332 / 7)} 97h47.5v5a23.75 23.75 0 0 1-47.5 0Z`} fill={i % 2 ? "#fff6e3" : "#fb5c26"} />)}
        {series(3).map(i => <path key={i} d={`M${98 + (2*i+1)*284/7} 53h40.8L${74+(2*i+2)*332/7} 98h-47.6Z`} fill="#fff6e3" />)}
        <path d="M145 184h20v25h-20zm34-13h20v38h-20zm34-16h20v54h-20z" />
        <circle cx="305" cy="214" r="4" />
      </g>
      <path d="M146 166l39-13 18 2 35-18m-14-2 16 1-4 14" stroke="#283893" strokeWidth="5" strokeLinecap="round" fill="none" />
      <g fill="#f35f2c"><path d="M108 52V33h264v19Z"/><circle cx="407" cy="50" r="11"/></g>
    </>
  );
}

function Morning() {
  return (
    <>
      <rect width="480" height="300" fill="#f8eed7" />
      <g fill="#24241f" fontFamily="Georgia, 'Times New Roman', serif" textAnchor="middle">
        <path d="M22 20h436v2H22zM22 90h436v1H22zM22 94h436v3H22z" />
        <text
          x="240"
          y="76"
          fontSize="61"
          letterSpacing="-3.6"
          fontWeight="bold"
          textLength="411"
          lengthAdjust="spacingAndGlyphs"
        >
          Point du matin
        </text>
      </g>
      <circle cx="245" cy="195" r="72" fill="#fa4a24" />
      <g fill="none" stroke="#24241f" strokeWidth="2.5">
        <path d="M83 159q8 -3 14 5q4 -10 15 -10m-1 -18q6 -1 10 3q3 -6 10 -6m-72 48q5 -2 11 2q2 -6 8 -7" />
      </g>
      {series(3).map((layer) => (
        <g key={layer} fill="#f8eed7" stroke="#272825">
          {series(18).map((i) => {
            const y = 186 + layer * 36 + i * 3.4;
            const offset = layer * 110 + Math.sin(i / 5) * 16;
            return (
              <path
                key={i}
                strokeWidth={i % 5 === 0 ? 2.3 : 1.3}
                d={`M${offset - 320} ${y} q70 -36 160 0 t160 0 t160 0 t160 0 t160 0 t160 0 v180h-960Z`}
              />
            );
          })}
        </g>
      ))}
    </>
  );
}

function Signal() {
  const trace =
    "M0 169l32 0 7 -5 8 12 6 -7 19 0 5 -13 7 36 8 -50 5 27 33 0 8 -7 9 7 11 0 10 -39 9 67 9 -31 23 0 8 -8 8 11 9 0 13 -102 12 149 9 -84 9 45 8 -9 23 0 11 -9 8 9 28 0 7 -23 7 38 9 -17 23 0 7 -12 8 12 32 0 7 -9 8 9 30 0";
  return (
    <>
      <rect width="480" height="300" fill="#131617" />
      <g stroke="#303538" strokeWidth=".9">
        {series(20).map((i) => (
          <path key={i} d={`M${i * 25} 0v300M0 ${i * 25}h480`} />
        ))}
      </g>
      <text
        x="26"
        y="70"
        fill="#f6f8f0"
        fontSize="54"
        letterSpacing="-3"
        fontWeight="600"
        fontFamily="Arial,sans-serif"
      >
        Signal
      </text>
      <g fill="#c1fe45">
        {series(5).map((i) => (
          <rect key={i} x={392 + 11 * i} y={57 - i * 6} width="6" height={9 + i * 6} />
        ))}
        <path d={trace} stroke="#c1fe45" fill="none" strokeWidth="3" strokeLinejoin="round" />
        <circle cx="247" cy="67" r="5" />
        <circle cx="247" cy="67" r="11" fill="none" stroke="#c1fe45" />
        {series(86).map((i) => {
          const height = (7 + 35 * Math.sin(i / 8) ** 4) * (0.4 + Math.cos(5 * i) ** 2);
          return (
            <rect
              key={i}
              x={26 + i * 5}
              y={274 - height}
              width="2.6"
              height={height}
              opacity={0.4 + height / 90}
            />
          );
        })}
      </g>
    </>
  );
}

function Tracks() {
  return (
    <>
      <rect width="480" height="300" fill="#ffbb93" />
      <path d="M0 0h480v300H0Z" fill="#183fc3" />
      <path d="M480 0A270 270 0 0 1 210 270H0v-94h210A176 176 0 0 0 386 0Z" fill="#ffbd95" />
      <path d="M0 300v-86h228a108 108 0 0 0 108 -108V0h-93v106a15 15 0 0 1 -15 15H0Z" fill="#fa4826" />
      <path d="M0 300L134 166l134 134Z" fill="#ffbd95" />
      <path d="M42 300L176 166l134 134Z" fill="#202023" />
      <path d="M85 300L219 166l134 134Z" fill="#fff3d9" />
      <circle cx="426" cy="252" r="82" fill="#fa4826" />
      <path d="M370 300l110 -110v110Z" fill="#ffbd95" />
      <g stroke="#fff3d9" strokeWidth="6">
        {series(12).map((i) => (
          <path key={i} transform={`rotate(${15 * i} 398 84)`} d="M398 24v120" />
        ))}
      </g>
      <text
        x="24"
        y="88"
        fill="#fff3d9"
        fontSize="77"
        letterSpacing="-5"
        fontWeight="800"
        fontFamily="Arial,sans-serif"
      >
        Pistes
      </text>
    </>
  );
}

function Leave() {
  const bars: [number, number, number, string][] = [
    [0, 0, 2, "#ffd9c7"], [1, 1, 4, "#ffe9a8"], [2, 0, 1, "#cdeed6"], [2, 3, 2, "#e6d9ff"], [3, 2, 3, "#ffd3e1"],
  ];
  return (
    <>
      <rect width="480" height="300" fill="#1746c7" />
      <text x="24" y="74" fill="#fff" fontSize="62" letterSpacing="-3.6" fontWeight="800" fontFamily="Arial,sans-serif">Congés</text>
      <rect x="24" y="102" width="432" height="240" rx="16" fill="#fff" />
      {series(4).map(row => series(5).map(day => (
        <rect key={row + "-" + day} x={36 + day * 82} y={114 + row * 47} width="78" height="43" rx="5" fill="#edf1fc" />
      )))}
      {bars.map(([row, from, days, color]) => (
        <rect key={row + "-" + from} x={42 + from * 82} y={132 + row * 47} width={days * 82 - 16} height="17" rx="8.5" fill={color} />
      ))}
      <rect x="288" y="132" width="148" height="17" rx="8.5" fill="#1746c7" />
    </>
  );
}

function Lunch() {
  return (
    <>
      <rect width="480" height="300" fill="#fff" />
      <g fill="#c4261d" opacity=".55">
        {series(9).map(i => <rect key={i} x={i * 60 - 30} width="30" height="300" />)}
        {series(6).map(i => <rect key={i} y={i * 60 - 30} width="480" height="30" />)}
      </g>
      <circle cx="240" cy="150" r="128" fill="#fff" />
      <circle cx="240" cy="150" r="94" fill="none" stroke="#ecd9d4" strokeWidth="3" />
      <g fontFamily="Georgia,'Times New Roman',serif" textAnchor="middle" fill="#2b1512">
        <text x="240" y="158" fontSize="60" letterSpacing="-3" fontWeight="bold" fill="#c4261d">Jeudi</text>
        <text x="240" y="190" fontSize="22" fontStyle="italic">on mange où ?</text>
      </g>
      <g fill="#2b1512">
        <path d="M50 66h5v44h6V66h5v44h6V66h5v52a14 14 0 0 1 -9 13v104a5 5 0 0 1 -9 0V131a14 14 0 0 1 -9 -13Z" />
        <path d="M410 66q26 22 18 88h-9v81a5 5 0 0 1 -9 0Z" />
      </g>
    </>
  );
}

function Stock() {
  const counts = [9, 4, 7], minimum = [6, 7, 4];
  return (
    <>
      <rect width="480" height="300" fill="#0f7a43" />
      <text x="24" y="74" fill="#fff" fontSize="62" letterSpacing="-3.6" fontWeight="800" fontFamily="Arial,sans-serif">Stock</text>
      {counts.map((count, row) => (
        <g key={row}>
          {series(Math.max(count, minimum[row]!)).map(i => (
            <rect
              key={i} x={26 + i * 44} y={108 + row * 62} width="35" height="35" rx="6" strokeWidth="3" strokeDasharray={i < count ? undefined : "6 5"}
              fill={i < count ? "#c9f2d4" : "none"} stroke={i < count ? "#c9f2d4" : "#ffc266"}
            />
          ))}
          <path d={`M0 ${152 + row * 62}h480v5H0Z`} fill="#08522b" />
        </g>
      ))}
    </>
  );
}

function Pattern({ slug }: { slug: string }) {
  // Mix every letter into every bit. Neighbouring names must not look alike.
  let hash = Array.from(slug).reduce((n, letter) => Math.imul(n ^ letter.charCodeAt(0), 0x01000193), 0x811c9dc5);
  hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b);
  hash = (hash ^ (hash >>> 13)) >>> 0;
  const colors = [
    ["#244542", "#dff39d", "#5bbda4"],
    ["#c8befd", "#382561", "#ff7641"],
    ["#f6ca60", "#212f43", "#ffedd5"],
    ["#fa978b", "#73444b", "#f9edcc"],
    ["#183fc3", "#ffbd95", "#fff3d9"],
    ["#fff3d9", "#fa4826", "#183fc3"],
    ["#dce9e4", "#1f5b4c", "#f4a950"],
    ["#33272a", "#f2c4d0", "#e4572e"],
  ][hash >>> 29]!;
  return (
    <>
      <rect width="480" height="300" fill={colors[0]} />
      {series(15).map((i) => {
        const bits = hash >>> (i * 2);
        return (
          <g
            key={i}
            transform={`translate(${40 + (i % 5) * 100} ${50 + Math.floor(i / 5) * 100}) rotate(${(bits % 4) * 90})`}
          >
            <path fill={colors[1]} d="M-50 -50 A100 100 0 0 1 50 50 H-50Z" />
            <path fill={colors[2]} d={bits % 3 ? "M-50 0A50 50 0 0 1 0 50H-50Z" : "M-50 -50L50 50H-50Z"} />
          </g>
        );
      })}
    </>
  );
}

export function Cover({ slug: address }: { slug: string }) {
  // A copy of a starter keeps the poster of its model, whatever its generated suffix.
  const slug = address.replace(/-[0-9a-f]{8}$/, "");
  return (
    <svg className="cover" aria-hidden="true" viewBox="0 0 480 300">
      {slug === "comptoir" ? (
        <Shop />
      ) : slug === "dossiers" ? (
        <Folders />
      ) : slug === "tresorerie" ? (
        <Treasury />
      ) : slug === "conges" ? (
        <Leave />
      ) : slug === "dejeuner" ? (
        <Lunch />
      ) : slug === "stock" ? (
        <Stock />
      ) : slug === "point-du-matin" ? (
        <Morning />
      ) : slug === "signal" ? (
        <Signal />
      ) : slug === "pistes" ? (
        <Tracks />
      ) : (
        <Pattern slug={slug} />
      )}
    </svg>
  );
}

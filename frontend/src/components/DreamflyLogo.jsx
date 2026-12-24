import { useId } from 'react';

/**
 * Crisp vector emblem of the Dreamfly Innovations logo:
 * - Top arc: DREAMFLY
 * - Bottom arc: INNOVATIONS
 * - Center: Lime-green veined dragonfly
 *
 * When `animated` is true, CSS classes animate the body reveal, wing flutter,
 * and circular text arcs smoothly.
 */
export default function DreamflyLogo({
  size = 160,
  animated = false,
  badge = false,
  className = '',
}) {
  const uid = useId().replace(/:/g, '');
  const topArcId = `dfi-top-arc-${uid}`;
  const botArcId = `dfi-bot-arc-${uid}`;

  return (
    <div
      className={`dfi-logo-wrap ${badge ? 'dfi-logo-badge' : ''} ${
        animated ? 'dfi-logo-animated' : ''
      } ${className}`}
      style={{ width: size, height: size }}
    >
      <svg
        viewBox="0 0 200 200"
        width="100%"
        height="100%"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="Dreamfly Innovations"
      >
        <defs>
          {/* Top arc curving clockwise across the upper semicircle */}
          <path id={topArcId} d="M 32,100 A 68,68 0 0,1 168,100" fill="none" />
          {/* Bottom arc curving counter-clockwise so text reads upright left-to-right */}
          <path id={botArcId} d="M 23,100 A 77,77 0 0,0 177,100" fill="none" />
        </defs>

        {/* Circular Arc Typography */}
        <g className="dfi-text-arcs">
          <text className="dfi-arc-text dfi-arc-top">
            <textPath href={`#${topArcId}`} startOffset="50%" textAnchor="middle">
              DREAMFLY
            </textPath>
          </text>
          <text className="dfi-arc-text dfi-arc-bottom">
            <textPath href={`#${botArcId}`} startOffset="50%" textAnchor="middle">
              INNOVATIONS
            </textPath>
          </text>
        </g>

        {/* Stylized Lime-Green Dragonfly */}
        <g className="dfi-dragonfly">
          {/* Left Wings */}
          <g className="dfi-wing-left">
            {/* Upper Left Wing */}
            <path
              d="M 96,84 C 82,78 58,69 44,69 C 40,69 42,74 52,79 C 67,85 83,87 96,87 Z"
              fill="#95d628"
            />
            <path
              d="M 94,85 C 79,80 61,73 48,72"
              stroke="#ecfccb"
              strokeWidth="0.9"
              strokeLinecap="round"
              fill="none"
              opacity="0.85"
            />
            <path
              d="M 86,86 C 74,83 63,79 54,77"
              stroke="#ecfccb"
              strokeWidth="0.7"
              strokeLinecap="round"
              fill="none"
              opacity="0.75"
            />
            {/* Lower Left Wing */}
            <path
              d="M 96,88 C 82,89 64,93 56,99 C 54,101 58,103 68,100 C 80,96 90,92 96,90 Z"
              fill="#89c920"
            />
            <path
              d="M 94,89 C 80,92 69,95 60,99"
              stroke="#ecfccb"
              strokeWidth="0.8"
              strokeLinecap="round"
              fill="none"
              opacity="0.8"
            />
          </g>

          {/* Right Wings */}
          <g className="dfi-wing-right">
            {/* Upper Right Wing */}
            <path
              d="M 104,84 C 118,78 142,69 156,69 C 160,69 158,74 148,79 C 133,85 117,87 104,87 Z"
              fill="#95d628"
            />
            <path
              d="M 106,85 C 121,80 139,73 152,72"
              stroke="#ecfccb"
              strokeWidth="0.9"
              strokeLinecap="round"
              fill="none"
              opacity="0.85"
            />
            <path
              d="M 114,86 C 126,83 137,79 146,77"
              stroke="#ecfccb"
              strokeWidth="0.7"
              strokeLinecap="round"
              fill="none"
              opacity="0.75"
            />
            {/* Lower Right Wing */}
            <path
              d="M 104,88 C 118,89 136,93 144,99 C 146,101 142,103 132,100 C 120,96 110,92 104,90 Z"
              fill="#89c920"
            />
            <path
              d="M 106,89 C 120,92 131,95 140,99"
              stroke="#ecfccb"
              strokeWidth="0.8"
              strokeLinecap="round"
              fill="none"
              opacity="0.8"
            />
          </g>

          {/* Head, Thorax & Segmented Abdomen */}
          <g className="dfi-dragonfly-body">
            <circle cx="100" cy="75" r="3.4" fill="#89c920" />
            <ellipse cx="100" cy="84.5" rx="3.4" ry="5.6" fill="#95d628" />
            <rect x="97.8" y="91.5" width="4.4" height="9.5" rx="1.6" fill="#95d628" />
            <rect x="98.1" y="102.2" width="3.8" height="9.5" rx="1.4" fill="#8fd123" />
            <rect x="98.4" y="112.9" width="3.2" height="9.5" rx="1.2" fill="#89c920" />
            <rect x="98.7" y="123.6" width="2.6" height="9.2" rx="1.1" fill="#83c21d" />
            <path d="M 98.9,134 L 101.1,134 L 100.3,145.5 L 99.7,145.5 Z" fill="#7cb81a" />
          </g>
        </g>
      </svg>
    </div>
  );
}

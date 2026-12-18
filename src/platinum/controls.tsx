import { useId } from 'react';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ProgressHTMLAttributes,
  ReactNode,
} from 'react';
import type { IconName } from './types';

export { Select } from './select';

/** Desktop icons on a 32-cell grid with single-cell outlines and bevel highlights. */
export function PixelIcon({
  name,
  size = 32,
  className = '',
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  const common = {
    stroke: '#262626',
    strokeWidth: 1,
    strokeLinejoin: 'miter' as const,
  };
  return (
    <svg
      className={`p9-pixel-icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      shapeRendering="crispEdges"
    >
      {name === 'disk' ? (
        <g {...common}>
          <path fill="#b9b9b9" d="M3.5 13.5l5-9h17l4 9v13h-26z" />
          <path fill="#eee" d="M4.5 13.5l5-8h15l4 8z" />
          <path fill="#aaa" d="M4.5 15.5h24v10h-24z" />
          <path stroke="#fff" fill="none" d="M5 16h22M5 17v7M10 7h14" />
          <path stroke="#777" fill="none" d="M6 24h20" />
          <path fill="#444" d="M7.5 18.5h10v2h-10z" />
          <path fill="#5e9c5e" d="M24.5 19.5h2v2h-2z" />
        </g>
      ) : name === 'folder' ? (
        <g {...common}>
          <path fill="#9daacc" d="M2.5 8.5h10l3-3h10l3 4v18h-26z" />
          <path fill="#d5dff5" d="M2.5 12.5h27l-2 15h-25z" />
          <path
            fill="none"
            stroke="#f6f8ff"
            d="M4 14h24M4 15v11M4 10h9l3-3h9"
          />
          <path fill="none" stroke="#8d99b6" d="M6 26h20l2-11" />
          <path fill="none" stroke="#bac6e1" d="M4 17h24M5 19h22" />
        </g>
      ) : name === 'trash' ? (
        <g {...common}>
          <path fill="#a7a7a7" d="M7.5 7.5h19l-2 23h-15z" />
          <path fill="#ddd" d="M8.5 8.5h17l-2 21h-13z" />
          <path fill="#ddd" d="M5.5 4.5h23v4h-23zM12.5 1.5h9v3h-9z" />
          <path
            stroke="#fff"
            fill="none"
            d="M7 6h20M10 10l1 18M14 11v15M19 11v15M23 10l-1 18"
          />
          <path stroke="#777" fill="none" d="M13 11v15M18 11v15M22 11l-1 15" />
          <path stroke="#aaa" d="M12 28h10" />
        </g>
      ) : name === 'computer' ? (
        <g {...common}>
          <path fill="#bcbcbc" d="M5.5 1.5h21v22h-21zM3.5 27.5h25v3h-25z" />
          <path fill="#eee" d="M6.5 2.5h19v19h-19zM12.5 23.5h7v4h-7z" />
          <path fill="#666" d="M8.5 4.5h15v13h-15z" />
          <path fill="#b9bee8" stroke="none" d="M10 6h12v10H10z" />
          <path fill="none" stroke="#333399" d="M12 9v2m7-2v2m-5 2h4l1-1" />
          <path stroke="#fff" d="M7 3h17M5 28h22" />
          <path stroke="#999" d="M8 19h11M24 19h1M7 29h18" />
        </g>
      ) : name === 'desktop' ? (
        <>
          <rect x="2" y="4" width="28" height="24" fill="#262626" />
          <rect x="4" y="6" width="24" height="20" fill="#bdbdbd" />
          <rect x="4" y="6" width="24" height="2" fill="#f1f1f1" />
          <rect x="6" y="8" width="20" height="16" fill="#8585ae" />
          <rect x="6" y="8" width="20" height="2" fill="#ddd" />
          <rect x="20" y="12" width="4" height="4" fill="#f3f1f8" />
          <rect x="20" y="18" width="4" height="4" fill="#e8e6d9" />
        </>
      ) : name === 'windows' ? (
        <>
          <rect x="8" y="4" width="22" height="18" fill="#262626" />
          <rect x="10" y="6" width="18" height="14" fill="#ddd" />
          <rect x="10" y="6" width="18" height="4" fill="#a0a0a0" />
          <rect x="2" y="10" width="22" height="18" fill="#262626" />
          <rect x="4" y="12" width="18" height="14" fill="#f6f6f6" />
          <rect x="4" y="12" width="18" height="4" fill="#9999c6" />
        </>
      ) : name === 'terminal' ? (
        <g {...common}>
          <path fill="#aaa" d="M2.5 3.5h27v23h-27z" />
          <path fill="#ddd" d="M3.5 4.5h25v21h-25z" />
          <path fill="#171717" d="M5.5 6.5h21v15h-21z" />
          <path stroke="#fff" fill="none" d="M4 5h23M4 6v18" />
          <path stroke="#ddd" fill="none" d="m8 10 4 3-4 3m7 0h6" />
          <path stroke="#777" d="M6 24h15M24 24h2" />
          <path fill="#bbb" d="M1.5 28.5h29v2h-29z" />
          <path stroke="#fff" d="M3 29h25" />
        </g>
      ) : name === 'appearance' ? (
        <g {...common}>
          <path fill="#bbb" d="M1.5 4.5h29v23h-29z" />
          <path fill="#eee" d="M2.5 5.5h27v21h-27z" />
          <path fill="#7070a5" d="M4.5 7.5h23v16h-23z" />
          <path stroke="none" fill="#a6a6cf" d="M5 8h22v8H5z" />
          <path stroke="none" fill="#e7e1a9" d="M22 9h3v3h-3z" />
          <path stroke="none" fill="#7373a6" d="M5 17l6-6 8 10h8v2H5z" />
          <path stroke="none" fill="#525284" d="M15 23l7-8 5 4v4z" />
          <path stroke="#fff" d="M3 6h25M3 7v18" />
          <path stroke="#999" d="M4 25h23" />
        </g>
      ) : name === 'gallery' ? (
        <g {...common}>
          <path fill="#ccc" d="M2.5 2.5h27v27h-27z" />
          <path stroke="#fff" d="M3 3h25M3 4v24" />
          <path fill="#d8d8ee" d="M5.5 6.5h9v7h-9z" />
          <path fill="#7777a8" d="M18.5 6.5h7v7h-7z" />
          <path fill="#eee" d="M5.5 18.5h9v7h-9z" />
          <path fill="#9999bf" d="M18.5 18.5h7v7h-7z" />
          <path stroke="#fff" d="M6 7h7M19 7h5M6 19h7M19 19h5" />
          <path stroke="#333399" d="M7 22h5M20 21l1 2 3-3" />
        </g>
      ) : name === 'network' ? (
        <g {...common}>
          <path fill="none" d="M15.5 12v6h-10v4m10-4h11v4" />
          <path stroke="#fff" fill="none" d="M16.5 13v6h-10v2m10-2h11v2" />
          <path
            fill="#ddd"
            d="M9.5 1.5h13v10h-13zM1.5 21.5h10v9h-10zM21.5 21.5h9v9h-9z"
          />
          <path
            fill="#9999cc"
            d="M11.5 3.5h9v5h-9zM3.5 23.5h6v4h-6zM23.5 23.5h5v4h-5z"
          />
          <path stroke="#fff" d="M10 2h11M2 22h8M22 22h7" />
          <path stroke="#888" d="M12 10h5M3 29h4M23 29h3" />
        </g>
      ) : name === 'save' ? (
        <g {...common}>
          <path fill="#7777aa" d="M3.5 1.5h21l4 4v25h-25z" />
          <path stroke="#aaaacc" fill="none" d="M4 2h20M4 3v26" />
          <path fill="#bbb" d="M8.5 1.5h14v12h-14z" />
          <path fill="#555" d="M17.5 3.5h3v7h-3z" />
          <path fill="#fafafa" d="M8.5 18.5h15v12h-15z" />
          <path fill="#ccf" stroke="none" d="M9 19h14v3H9z" />
          <path stroke="#aaa" d="M11 24h10M11 27h8" />
          <path stroke="#fff" d="M10 3h5M10 4v7" />
        </g>
      ) : name === 'github' ? (
        <g stroke="none">
          <path fill="#262626" d="M4 1h24v2h3v25h-2v3H4v-2H1V4h3z" />
          <path fill="#eee" d="M4 2h23v2h3v23h-2v3H5v-2H2V5h2z" />
          <path fill="#fff" d="M4 3h23v1H4v23H3V4h1z" />
          <path fill="#999" d="M29 5h1v22h-2v3H5v-1h22v-2h2z" />
          {/* GitHub's 24px mark from Primer Octicons. See public/licenses/Octicons-MIT.txt. */}
          <path
            transform="translate(4 4)"
            fill="#1f2328"
            d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943"
          />
        </g>
      ) : name === 'latest' ? (
        <g stroke="none">
          <path fill="#262626" d="M2 4h4V1h4v3h10V1h4v3h4v23H2z" />
          <path fill="#fcfaf1" d="M4 6h22v19H4z" />
          <path fill="#c65851" d="M4 6h22v6H4z" />
          <path fill="#8c3535" d="M4 11h22v1H4z" />
          <path fill="#262626" d="M6 5h4v4H6zm14 0h4v4h-4z" />
          <path fill="#ddd" d="M7 3h2v5H7zm14 0h2v5h-2z" />
          <path
            fill="#73738d"
            d="M6 14h3v3H6zm5 0h3v3h-3zM6 19h3v3H6zm5 0h3v3h-3z"
          />
          <path
            fill="#262626"
            d="M19 14h8v2h2v2h2v9h-2v2h-2v2h-8v-2h-2v-2h-2v-9h2v-2h2z"
          />
          <path fill="#aec4dc" d="M19 16h8v2h2v9h-2v2h-8v-2h-2v-9h2z" />
          <path fill="#fff" d="M19 17h7v1h1v7h-2v2h-6v-2h-1v-7h1z" />
          <path fill="#262626" d="M22 18h2v4h3v2h-5z" />
        </g>
      ) : name === 'newspaper' ? (
        <g stroke="none">
          <path fill="#262626" d="M2 4h24v4h4v16l-4 4H6l-4-4z" />
          <path fill="#f1f0f3" d="M4 6h20v18H4z" />
          <path fill="#b9bbd0" d="M26 10h2v14l-2 2H6l-2-2h22z" />
          <path fill="#939ec9" d="M6 8h16v4H6z" />
          <path fill="#6879aa" d="M6 10h16v2H6z" />
          <path
            fill="#6f727e"
            d="M6 14h6v2H6zm8 0h8v2h-8zM6 18h6v2H6zm8 0h8v2h-8zM6 22h4v2H6zm8 0h6v2h-6z"
          />
        </g>
      ) : name === 'papers' ? (
        <g stroke="none">
          <path fill="#262626" d="M8 2h16v4h4v4h2v18h-6v2H4V8h4z" />
          <path fill="#aeb8bf" d="M10 4h12v4H10zM24 8h2v2h2v16h-4V12h-2V8h2z" />
          <path fill="#fcfaf1" d="M6 10h12v4h4v14H6z" />
          <path fill="#aeb8bf" d="M18 10h2v2h2v2h-4z" />
          <path fill="#5a7777" d="M8 14h8v2H8zm0 4h10v2H8zm0 4h8v2H8z" />
          <path
            fill="#262626"
            d="M20 16h6v2h2v6h-2v2h2v2h2v2h-4v-2h-2v-2h-4v-2h-2v-6h2z"
          />
          <path fill="#b9dbd2" d="M20 18h6v6h-6z" />
          <path fill="#eef9f5" d="M20 18h4v2h-2v2h-2z" />
        </g>
      ) : name === 'prompts' ? (
        <g stroke="none">
          <path fill="#29262b" d="M6 4h6V2h8v2h6v2h2v22h-2v2H6v-2H4V6h2z" />
          <path fill="#be8973" d="M6 6h20v22H6z" />
          <path fill="#a07061" d="M6 26h18V6h2v22H6z" />
          <path fill="#fff2e6" d="M8 8h16v18H8z" />
          <path fill="#6c4d56" d="M12 4h8v2h2v4H10V6h2z" />
          <path fill="#f1c7b1" d="M14 4h4v2h-4z" />
          <path
            fill="#4d3945"
            d="M10 12h2v2h2v2h2v2h-2v2h-2v2h-2v-4h2v-2h-2zm8 8h4v2h-4z"
          />
        </g>
      ) : name === 'research' ? (
        <g stroke="none">
          <path fill="#252737" d="M6 2h19v2h3v23h-3v3H6v-2H4V4h2z" />
          <path fill="#6879a9" d="M6 4h19v22H6z" />
          <path fill="#a4b6e0" d="M6 4h3v22H6zm3 0h16v2H9z" />
          <path fill="#ece9db" d="M9 7h14v17H9zm0 19h16v2H9z" />
          <path fill="#858aa0" d="M11 10h10v1H11zm0 3h10v1H11zm0 3h5v1h-5z" />
          <path
            fill="#252737"
            d="M16 19h6v-2h8v2h2v7h-2v2h-6v2h-8v-2h-2v-7h2z"
          />
          <path
            fill="#c1d4ec"
            d="M16 21h2v-2h5v2h-5v5h5v2h-5v-2h-2zm8-2h6v6h-2v2h-4v-2h4v-4h-4zm-4 3h6v2h-6z"
          />
        </g>
      ) : name === 'info' ? (
        <g {...common}>
          <path fill="#7777aa" d="M8.5 1.5h16l6 6v17l-6 6h-16l-7-6v-17z" />
          <path fill="#d6d6ef" d="M9.5 2.5h14l6 6v15l-6 6h-14l-7-6v-15z" />
          <path stroke="#fff" fill="none" d="M9 4h14M4 9v13" />
          <path
            fill="#333399"
            stroke="none"
            d="M14 7h5v4h-5zM12 14h7v10h3v2H11v-2h3v-8h-2z"
          />
        </g>
      ) : (
        <g {...common}>
          <path fill="#aaa" d="M6.5 2.5h14l6 6v23h-20z" />
          <path
            fill={name === 'notes' ? '#fffbd7' : '#fff'}
            d="M5.5 1.5h14l6 6v23h-20z"
          />
          <path fill="#ddd" d="M19.5 1.5v6h6" />
          <path
            stroke={name === 'notes' ? '#eeebc9' : '#eee'}
            d="M7 3v25M8 29h15"
          />
          {name === 'image' ? (
            <>
              <path fill="#acb4d5" d="M8.5 11.5h14v13h-14z" />
              <path stroke="none" fill="#eee7bc" d="M18 13h3v3h-3z" />
              <path stroke="none" fill="#666699" d="M9 22l4-6 5 6 4-4v6H9z" />
              <path stroke="#aaa" d="M9 27h11" />
            </>
          ) : (
            <>
              <path
                stroke={name === 'notes' ? '#aaa882' : '#999'}
                d="M9 11h12M9 14h12M9 17h12M9 20h12M9 23h8"
              />
              {name === 'notes' && (
                <>
                  <path
                    fill="#d2af5c"
                    d="M23.5 13.5l3-1 3 3-1 3-10 10-4 1 1-4z"
                  />
                  <path stroke="#fff0af" d="M16 26l10-10" />
                  <path fill="#555" d="M14.5 29.5l1-4 3 3z" />
                </>
              )}
            </>
          )}
        </g>
      )}
    </svg>
  );
}

export function Button({
  primary = false,
  className = '',
  children,
  onPointerDown,
  onClick,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return (
    <button
      type="button"
      className={`p9-button ${primary ? 'p9-default' : ''} ${className}`}
      {...props}
      onPointerDown={(event) => {
        // Safari does not focus buttons on pointer activation. Modal openers must
        // have a stable focus target before their click handler opens the dialog.
        if (event.button === 0)
          event.currentTarget.focus({ preventScroll: true });
        onPointerDown?.(event);
      }}
      onClick={(event) => {
        // WebKit's intervening native mousedown can undo pointerdown focus.
        // Reaffirm it at activation, before application code opens a modal/menu.
        event.currentTarget.focus({ preventScroll: true });
        onClick?.(event);
      }}
    >
      {children}
    </button>
  );
}

export function Field({
  label,
  className = '',
  id,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label?: ReactNode }) {
  const generated = useId();
  const inputId = id || generated;
  const input = (
    <input id={inputId} className={`p9-field ${className}`} {...props} />
  );
  return label ? (
    <label className="p9-field-label" htmlFor={inputId}>
      {label}
      {input}
    </label>
  ) : (
    input
  );
}

export function Checkbox({
  children,
  label,
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label?: ReactNode;
}) {
  return (
    <label className={`p9-checkbox ${className}`}>
      <input type="checkbox" {...props} />
      <span>{label ?? children}</span>
    </label>
  );
}

export function Radio({
  children,
  label,
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label?: ReactNode;
}) {
  return (
    <label className={`p9-radio ${className}`}>
      <input type="radio" {...props} />
      <span>{label ?? children}</span>
    </label>
  );
}

export function Progress({
  label,
  id,
  className = '',
  ...props
}: ProgressHTMLAttributes<HTMLProgressElement> & { label: ReactNode }) {
  const generated = useId();
  const progressId = id || generated;
  return (
    <label className="p9-progress-label" htmlFor={progressId}>
      <span>{label}</span>
      <progress
        id={progressId}
        className={`p9-progress ${className}`}
        {...props}
      />
    </label>
  );
}

export function Tabs({
  tabs,
  value,
  onChange,
  children,
  label = 'Tabs',
}: {
  tabs: {
    id: string;
    label: string;
    content?: ReactNode;
    disabled?: boolean;
  }[];
  value: string;
  onChange: (id: string) => void;
  children?: ReactNode;
  label?: string;
}) {
  const prefix = useId();
  return (
    <div className="p9-tabs">
      <div
        role="tablist"
        aria-label={label}
        className="p9-tab-list"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
            return;
          event.preventDefault();
          const available = tabs.filter((tab) => !tab.disabled);
          const current = available.findIndex((tab) => tab.id === value);
          const index =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? available.length - 1
                : (current +
                    (event.key === 'ArrowRight' ? 1 : -1) +
                    available.length) %
                  available.length;
          const next = available[index];
          if (next) {
            onChange(next.id);
            document.getElementById(`${prefix}-${next.id}`)?.focus();
          }
        }}
      >
        {tabs.map((tab) => (
          <button
            type="button"
            id={`${prefix}-${tab.id}`}
            key={tab.id}
            role="tab"
            disabled={tab.disabled}
            aria-selected={tab.id === value}
            aria-controls={`${prefix}-panel`}
            tabIndex={tab.id === value ? 0 : -1}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              onChange(tab.id);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        id={`${prefix}-panel`}
        role="tabpanel"
        aria-labelledby={`${prefix}-${value}`}
        className="p9-tab-panel"
      >
        {tabs.find((tab) => tab.id === value)?.content ?? children}
      </div>
    </div>
  );
}

export function StatusBar({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="status" className={`p9-status ${className}`}>
      {children}
    </div>
  );
}

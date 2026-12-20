/**
 * Gallery (UI05): every kit part in every variant (size, tone, density) and state, in one matrix,
 * so a token change can be reviewed in one place. Dev only (reached through Gallery.tsx).
 */
import { Button, Chip, IconButton, KeyMarker, Notice, Select, TextField, Toggle } from './index';

const SIZES = ['sm', 'md', 'lg'] as const;
const TONES = ['default', 'primary', 'danger', 'ok', 'warn', 'ghost'] as const;
const OPTIONS = [
  { value: 'a', label: 'Option A' },
  { value: 'b', label: 'Option B' },
];

function Matrix({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} data-testid={`gallery-matrix-${title}`}>
      <h2 className="rr-gallery-section">{title}</h2>
      <div className="rr-gallery-matrix">{children}</div>
    </section>
  );
}
const Line = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <>
    <b>{label}</b>
    <div className="rr-gallery-row">{children}</div>
  </>
);

export function GalleryVariants() {
  return (
    <>
      <Matrix title="Button: tone x size x state">
        {SIZES.map((size) => (
          <Line key={size} label={`size ${size}`}>
            {TONES.map((tone) => (
              <Button key={tone} variant={tone} size={size}>
                {tone}
              </Button>
            ))}
            <Button size={size} disabled>
              disabled
            </Button>
            {TONES.filter((t) => t !== 'ghost').map((tone) => (
              <Button key={`p-${tone}`} variant={tone} size={size} aria-pressed="true">
                {`${tone} pressed`}
              </Button>
            ))}
            <IconButton label="Icon" size={size}>
              <span aria-hidden="true">+</span>
            </IconButton>
          </Line>
        ))}
      </Matrix>
      <Matrix title="Chip: tone x size">
        {SIZES.map((size) => (
          <Line key={size} label={`size ${size}`}>
            {(['idle', 'ok', 'warn', 'error'] as const).map((tone) => (
              <Chip key={tone} tone={tone} size={size}>
                {tone}
              </Chip>
            ))}
            {(['idle', 'ok', 'warn', 'error'] as const).map((tone) => (
              <Chip key={`b-${tone}`} tone={tone} size={size} onClick={() => {}}>
                {`${tone} button`}
              </Chip>
            ))}
          </Line>
        ))}
      </Matrix>
      <Matrix title="KeyMarker: state x blocked">
        {(['untracked', 'animated', 'partial', 'keyed'] as const).map((state) => (
          <Line key={state} label={state}>
            <KeyMarker state={state} label="Position" tip={`Key Position (${state})`} />
            <KeyMarker
              state={state}
              label="Position"
              tip="unused"
              blocked="Pause to key (the clock is running)"
            />
          </Line>
        ))}
      </Matrix>
      <Matrix title="Select / TextField: size x state">
        {SIZES.map((size) => (
          <Line key={size} label={`size ${size}`}>
            <Select
              aria-label={`Select ${size}`}
              size={size}
              options={OPTIONS}
              value="a"
              onChange={() => {}}
            />
            <Select
              aria-label={`Select ${size} disabled`}
              size={size}
              options={OPTIONS}
              value="b"
              disabled
              onChange={() => {}}
            />
            <TextField aria-label={`Text ${size}`} size={size} defaultValue="text" />
            <TextField
              aria-label={`Text ${size} invalid`}
              size={size}
              defaultValue="invalid"
              invalid
            />
            <TextField
              aria-label={`Text ${size} disabled`}
              size={size}
              defaultValue="disabled"
              disabled
            />
          </Line>
        ))}
      </Matrix>
      <Matrix title="Notice: tone">
        {(['warn', 'error'] as const).map((tone) => (
          <Line key={tone} label={tone}>
            <div style={{ flex: 1 }}>
              <Notice
                tone={tone}
                label={`Notice ${tone}`}
                message={`A ${tone} strip: what happened and what to do next.`}
                actions={[{ label: 'OK', onClick: () => {} }]}
              />
            </div>
          </Line>
        ))}
      </Matrix>
      <Matrix title="Density (data-density on any ancestor)">
        {(['compact', undefined, 'comfortable'] as const).map((density) => (
          <Line key={density ?? 'default'} label={density ?? 'default'}>
            <div className="rr-gallery-row rr-gallery-density" data-density={density}>
              <Button>Button</Button>
              <TextField aria-label={`Text ${density ?? 'default'}`} defaultValue="text" />
              <Select
                aria-label={`Select ${density ?? 'default'}`}
                options={OPTIONS}
                value="a"
                onChange={() => {}}
              />
              <Toggle checked onChange={() => {}}>
                Toggle
              </Toggle>
            </div>
          </Line>
        ))}
      </Matrix>
    </>
  );
}

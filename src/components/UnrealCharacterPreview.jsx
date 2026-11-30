import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  UNREAL_CHARACTER_RENDERS,
  UNREAL_PREVIEW_AHEAD,
  UNREAL_PREVIEW_ASSET_ROOT,
  UNREAL_PREVIEW_PATH,
  UNREAL_PREVIEW_SHOWN,
  findUnrealRender,
  unrealRenderUrl,
} from '../unreal/characterPreview.js';
import './UnrealCharacterPreview.css';

// Overview entry point. A plain link: opening the preview is a full navigation,
// so the game is not left mounted behind it.
export function UnrealPreviewCard() {
  return (
    <a className="mode-card unreal-preview-card" href={UNREAL_PREVIEW_PATH}>
      <img
        className="unreal-preview-card-thumb"
        src={`${UNREAL_PREVIEW_ASSET_ROOT}/card-thumb.webp`}
        alt=""
        width="224"
        height="224"
        decoding="async"
      />
      <span>
        <strong>Unreal Character Preview</strong>
        <small>View fighter stills and a studio clip</small>
      </span>
      <ChevronRight size={28} aria-hidden="true" />
    </a>
  );
}

function selectedIdFromUrl() {
  return findUnrealRender(new URLSearchParams(window.location.search).get('still')).id;
}

export default function UnrealCharacterPreview() {
  const [selectedId, setSelectedId] = useState(selectedIdFromUrl);
  const selected = findUnrealRender(selectedId);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Unreal character preview · JiuQuest';
    const onPopState = () => setSelectedId(selectedIdFromUrl());
    window.addEventListener('popstate', onPopState);
    return () => {
      document.title = previous;
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  function selectView(id) {
    if (id === selectedId) return;
    const url = new URL(window.location.href);
    if (id === UNREAL_CHARACTER_RENDERS[0].id) url.searchParams.delete('still');
    else url.searchParams.set('still', id);
    window.history.pushState(null, '', url);
    setSelectedId(id);
  }

  return (
    <main className="unreal-preview-page">
      <div className="unreal-preview-top">
        <span className="unreal-preview-brand"><span className="unreal-preview-mark" aria-hidden="true">JQ</span>JIUQUEST</span>
        <a href="/">Return to JiuQuest <span aria-hidden="true">↗</span></a>
      </div>

      <header className="unreal-preview-intro">
        <div>
          <span className="unreal-preview-eyebrow">UNREAL CHARACTER PREVIEW</span>
          <h1>A first look at the new fighter.</h1>
          <p>Explore the original Unreal Engine fighter captures and a two-character studio study. The first athlete also appears in the Fighter Creator and the Arena's opening stance.</p>
        </div>
        <span className="unreal-preview-mode">UNREAL ENGINE<span>Stills and video</span></span>
      </header>

      <div className="unreal-preview-grid">
        <section className="unreal-preview-viewer" aria-label="Character gallery">
          <figure>
            <div className={selected.video ? 'unreal-preview-frame unreal-preview-film' : 'unreal-preview-frame'}>
              {selected.video ? (
                <video
                  key={selected.id}
                  src={unrealRenderUrl(selected.video)}
                  poster={unrealRenderUrl(selected)}
                  width={selected.width}
                  height={selected.height}
                  controls
                  playsInline
                  preload="none"
                  aria-label={selected.alt}
                  aria-describedby="unreal-preview-caption"
                />
              ) : (
                <>
                  <img
                    key={selected.id}
                    src={unrealRenderUrl(selected)}
                    alt={selected.alt}
                    width={selected.width}
                    height={selected.height}
                    decoding="async"
                  />
                  <span className="unreal-preview-badge">Unreal Engine capture · still image</span>
                </>
              )}
            </div>
            <figcaption aria-live="polite">
              <strong>{selected.title}</strong>
              <span id="unreal-preview-caption">{selected.caption}</span>
              <a href={unrealRenderUrl(selected)} target="_blank" rel="noreferrer">{selected.video ? 'Open the full-size still' : 'Open the full capture'} <span aria-hidden="true">↗</span></a>
            </figcaption>
          </figure>
          <div className="unreal-preview-views" role="group" aria-label="Character views">
            {UNREAL_CHARACTER_RENDERS.map((render) => {
              const thumbnail = render.thumbnail ?? render;
              return (
                <button
                  key={render.id}
                  type="button"
                  aria-pressed={render.id === selected.id}
                  onClick={() => selectView(render.id)}
                >
                  <img src={unrealRenderUrl(thumbnail)} alt="" width={thumbnail.width} height={thumbnail.height} decoding="async" />
                  <span>{render.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        <aside className="unreal-preview-notes" aria-label="Preview status">
          <div>
            <span className="unreal-preview-eyebrow">IN THE GALLERY</span>
            <ul>
              {UNREAL_PREVIEW_SHOWN.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </div>
          <div>
            <span className="unreal-preview-eyebrow">STILL AHEAD</span>
            <ul>
              {UNREAL_PREVIEW_AHEAD.map((item) => <li key={item}>{item}</li>)}
            </ul>
            <p>Technique animations in Arena and Training move to Unreal clips one technique at a time. Each technique keeps the current characters until its clips are ready.</p>
          </div>
          <p className="unreal-preview-safe">Preview only. Your saved fighters, training repetitions, unlocks, and arena results stay unchanged.</p>
        </aside>
      </div>
    </main>
  );
}

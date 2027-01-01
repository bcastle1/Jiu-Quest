import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { beltLabels } from '../data/curriculum.js';
import { findStance } from '../unreal/stances.js';
import { standingMediaUrl } from '../unreal/standingMedia.js';
import StanceCard from './StanceCard.jsx';
import { useStancePortraits } from './useStancePortraits.js';

function OpponentPicture({ npc, lazy }) {
  const frame = useRef(null);
  const [visible, setVisible] = useState(!lazy || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!lazy || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      root: frame.current.closest('[role="listbox"]'), rootMargin: '64px 0px',
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [lazy]);
  const stance = findStance(npc.stance);
  const pictures = useStancePortraits(visible ? npc : null, npc, 'opponent', stance.id);
  return (
    <span className="opponent-picture" ref={frame} data-stance={stance.id} aria-hidden="true">
      {visible && <StanceCard stance={stance.stance} src={standingMediaUrl(stance.picture)}
        rank={npc} portrait={pictures?.[stance.stance]} />}
    </span>
  );
}

function OpponentName({ npc, id }) {
  return (
    <span className="opponent-name" id={id}>
      <bdi>{npc.name}</bdi>
      <small>{beltLabels[npc.belt] ?? npc.belt}</small>
    </span>
  );
}

export default function OpponentPicker({ opponents, selected, onChange }) {
  const trigger = useRef(null);
  const menu = useRef(null);
  const search = useRef({ text: '', time: 0 });
  const [highlight, setHighlight] = useState(null);
  const open = highlight !== null;
  const active = opponents.find(npc => npc.id === highlight) ?? selected;
  const optionId = npc => 'arena-rival-' + npc.id;

  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current;
    const position = event => {
      if (event?.target === list) return;
      const rect = trigger.current.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const above = rect.top > below && below < Math.min(list.scrollHeight + 16, 340);
      list.classList.toggle('above', above);
      list.style.maxHeight = `min(21rem, ${Math.max(80, (above ? rect.top : below) - 16)}px)`;
    };
    const dismiss = event => {
      const button = trigger.current;
      if (button && !button.contains(event.target) && !list.contains(event.target)
        && !event.target.closest('label[for="arena-opponent"]')) setHighlight(null);
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current;
    const row = document.getElementById(optionId(active));
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
    }
  }, [open, active.id]);

  function choose(npc) {
    setHighlight(null);
    trigger.current.focus({ preventScroll: true });
    if (npc.id !== selected.id) onChange(npc.id);
  }

  function handleKey(event) {
    if (event.ctrlKey || event.metaKey || event.isComposing) return;
    const { key } = event;
    if (key === 'Tab') { setHighlight(null); return; }
    if (key === 'Escape') {
      if (!open) return;
      setHighlight(null);
    } else if (key === 'Enter' || key === ' ') {
      if (open) choose(active);
      else setHighlight(selected.id);
    } else if (key === 'Home' || key === 'End') {
      setHighlight((key === 'Home' ? opponents[0] : opponents.at(-1)).id);
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      const index = opponents.indexOf(active) + (key === 'ArrowDown' ? 1 : -1);
      setHighlight(opponents[Math.max(0, Math.min(index, opponents.length - 1))].id);
    } else if (key.length === 1 && !event.altKey) {
      const now = Date.now();
      const text = (now - search.current.time < 700 ? search.current.text : '') + key.toLowerCase();
      search.current = { text, time: now };
      const match = opponents.find(npc => npc.name.toLowerCase().startsWith(text));
      if (match) setHighlight(match.id);
    } else return;
    event.preventDefault();
  }

  return (
    <div className="arena-opponent-picker">
      <button type="button" id="arena-opponent" role="combobox" aria-label="Choose opponent"
        aria-describedby="arena-opponent-summary arena-points" aria-expanded={open} aria-haspopup="listbox"
        aria-controls={open ? 'arena-opponents' : undefined} aria-activedescendant={open ? optionId(active) : undefined}
        data-opponent-id={selected.id} ref={trigger} onKeyDown={handleKey}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setHighlight(open ? null : selected.id);
        }}>
        <OpponentPicture npc={selected} />
        <OpponentName npc={selected} id="arena-opponent-summary" />
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="arena-opponent-list" role="listbox" aria-label="Opponents" id="arena-opponents"
          ref={menu} onMouseDown={event => event.preventDefault()}>
          {opponents.map(npc => (
            <div key={npc.id} id={optionId(npc)} data-opponent-id={npc.id} role="option"
              aria-selected={npc.id === selected.id} className={npc.id === active.id ? 'highlighted' : undefined}
              onClick={() => choose(npc)}>
              <OpponentPicture npc={npc} lazy />
              <OpponentName npc={npc} />
              {npc.id === selected.id && <Check size={17} aria-hidden="true" />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

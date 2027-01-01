import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { getBeltStatus } from '../beltProgress.js';
import { beltLabels } from '../data/curriculum.js';
import { findStance } from '../unreal/stances.js';
import { standingMediaUrl } from '../unreal/standingMedia.js';
import StanceCard from './StanceCard.jsx';
import { useStancePortraits } from './useStancePortraits.js';

function RosterEntry({ fighter, side, lazy, summaryId, children }) {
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
  const stance = findStance(fighter.stance);
  const rank = side === 'opponent' ? fighter : getBeltStatus(fighter);
  const pictures = useStancePortraits(visible ? fighter : null, rank, side, stance.id);
  return (
    <>
      <span className="roster-picture" ref={frame} data-stance={stance.id} aria-hidden="true">
        {visible && <StanceCard stance={stance.stance} src={standingMediaUrl(stance.picture)}
          rank={rank} portrait={pictures?.[stance.stance]} />}
      </span>
      {children ?? (
        <span className="roster-name" id={summaryId}>
          <bdi>{fighter.name}</bdi>
          <small>{beltLabels[rank.belt] ?? rank.belt}
            {side === 'fighter' && rank.stripes > 0 && ` · ${rank.stripes} ${rank.stripes === 1 ? 'stripe' : 'stripes'}`}
          </small>
        </span>
      )}
    </>
  );
}

export default function RosterPicker({ fighters, selected, onChange, side = 'fighter', children }) {
  const opponent = side === 'opponent';
  const id = opponent ? 'arena-opponent' : 'active-fighter';
  const listId = opponent ? 'arena-opponents' : 'active-fighters';
  const summaryId = id + '-summary';
  const dataId = opponent ? 'data-opponent-id' : 'data-fighter-id';
  const trigger = useRef(null);
  const menu = useRef(null);
  const search = useRef({ text: '', time: 0 });
  const [highlight, setHighlight] = useState(null);
  const open = highlight !== null;
  const active = fighters.find(fighter => fighter.id === highlight) ?? selected;
  const optionId = index => listId + '-' + index;
  const activeIndex = fighters.indexOf(active);

  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current;
    const position = event => {
      if (event?.target === list) return;
      const rect = trigger.current.getBoundingClientRect();
      // The header menu is wider than the fighter control on small phones.
      if (!opponent) {
        const width = list.offsetWidth;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        list.style.left = (left - list.offsetParent.getBoundingClientRect().left) + 'px';
      }
      const below = window.innerHeight - rect.bottom;
      const above = rect.top > below && below < Math.min(list.scrollHeight + 16, 340);
      list.classList.toggle('above', above);
      list.style.maxHeight = `min(21rem, ${Math.max(80, (above ? rect.top : below) - 16)}px)`;
    };
    const dismiss = event => {
      const button = trigger.current;
      if (button && !button.contains(event.target) && !list.contains(event.target)
        && !event.target.closest('label[for="' + id + '"]')) setHighlight(null);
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
  }, [open, id, opponent]);

  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current;
    const row = document.getElementById(optionId(activeIndex));
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
    }
  }, [open, activeIndex]);

  function choose(fighter) {
    setHighlight(null);
    trigger.current.focus({ preventScroll: true });
    if (fighter.id !== selected.id) onChange(fighter.id);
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
      setHighlight((key === 'Home' ? fighters[0] : fighters.at(-1)).id);
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      const index = activeIndex + (key === 'ArrowDown' ? 1 : -1);
      setHighlight(fighters[Math.max(0, Math.min(index, fighters.length - 1))].id);
    } else if (key.length === 1 && !event.altKey) {
      const now = Date.now();
      const text = (now - search.current.time < 700 ? search.current.text : '') + key.toLowerCase();
      search.current = { text, time: now };
      const match = fighters.find(fighter => fighter.name.toLowerCase().startsWith(text));
      if (match) setHighlight(match.id);
    } else return;
    event.preventDefault();
  }

  return (
    <>
      <button type="button" id={id} className={opponent ? undefined : 'fighter-select'}
        role="combobox" aria-label={opponent ? 'Choose opponent' : 'Active fighter'}
        aria-describedby={opponent ? summaryId + ' arena-points' : summaryId} aria-expanded={open} aria-haspopup="listbox"
        aria-controls={open ? listId : undefined} aria-activedescendant={open ? optionId(activeIndex) : undefined}
        {...{ [dataId]: selected.id }} ref={trigger} onKeyDown={handleKey}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setHighlight(open ? null : selected.id);
        }}>
        <RosterEntry fighter={selected} side={side} summaryId={summaryId}>{children}</RosterEntry>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="roster-list" role="listbox" aria-label={opponent ? 'Opponents' : 'Fighters'} id={listId}
          ref={menu} onMouseDown={event => event.preventDefault()}>
          {fighters.map((fighter, index) => (
            <div key={fighter.id} id={optionId(index)} {...{ [dataId]: fighter.id }} role="option"
              aria-selected={fighter.id === selected.id} className={fighter.id === active.id ? 'highlighted' : undefined}
              onClick={() => choose(fighter)}>
              <RosterEntry fighter={fighter} side={side} lazy />
              {fighter.id === selected.id && <Check size={17} aria-hidden="true" />}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

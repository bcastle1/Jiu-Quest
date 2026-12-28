import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, ChevronDown, CirclePlay, ListFilter, ScanEye, Search, X } from 'lucide-react';
import { categories, findDefinitions, letters } from '../data/definitionSearch.js';
import { availableDemos } from '../data/definitionDemos.js';
import artwork from '../assets/lab-definitions.webp';
import './Definitions.css';

export default function Definitions({ trainingMoves, visit }) {
  const [saved] = useState(() => visit.current);
  const [query, setQuery] = useState(saved?.query ?? '');
  const [category, setCategory] = useState(saved?.category ?? '');
  const [letter, setLetter] = useState(saved?.letter ?? '');
  const [showTop, setShowTop] = useState(false);
  const heading = useRef(null);
  const returnLink = useRef(null);
  const search = useRef(null);
  const results = findDefinitions(query, category, letter);
  const demos = useMemo(() => availableDemos(trainingMoves), [trainingMoves]);

  useEffect(() => {
    const title = document.title;
    document.title = 'Jiu-Jitsu Definitions | JiuQuest';
    (returnLink.current ?? heading.current).focus({ preventScroll: true });
    return () => { document.title = title; };
  }, []);

  useEffect(() => {
    if (!window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => setShowTop(!entry.isIntersecting));
    observer.observe(search.current);
    return () => observer.disconnect();
  }, []);

  function clearFilters() {
    setQuery('');
    setCategory('');
    setLetter('');
    search.current.focus();
  }

  return (
    <section className="definitions" aria-labelledby="definitions-title">
      <header className="definitions-hero">
        <img src={artwork} alt="" width="2172" height="724" />
        <a href="#lab"><ArrowLeft size={16} aria-hidden="true" />Back to Lab</a>
        <h1 id="definitions-title" ref={heading} tabIndex={-1}>Jiu-Jitsu <span>Definitions</span></h1>
      </header>

      <div className="definitions-tools" role="search" aria-label="Jiu-jitsu definitions">
        <div className="definitions-fields">
          <label className="definitions-search">
            <Search size={19} aria-hidden="true" />
            <input type="search" ref={search} value={query} onChange={event => setQuery(event.target.value)}
              placeholder="Search terms and definitions" aria-label="Search terms and definitions" />
          </label>
          <label className="definitions-category">
            <ListFilter size={18} aria-hidden="true" />
            <select aria-label="Category" value={category} onChange={event => setCategory(event.target.value)}>
              <option value="">All categories</option>
              {categories.map(name => <option key={name}>{name}</option>)}
            </select>
            <ChevronDown size={16} aria-hidden="true" />
          </label>
          <label className="definitions-initial">
            <select aria-label="First letter" value={letter} onChange={event => setLetter(event.target.value)}>
              <option value="">All letters</option>
              {letters.map(initial => <option key={initial}>{initial}</option>)}
            </select>
            <ChevronDown size={16} aria-hidden="true" />
          </label>
        </div>
        <div className="definitions-letters" role="group" aria-label="First letter">
          {['', ...letters].map(initial => (
            <button type="button" key={initial} aria-pressed={letter === initial}
              onClick={() => setLetter(initial === letter ? '' : initial)}>
              {initial || 'All'}
            </button>
          ))}
        </div>
      </div>

      <div className="definitions-count">
        <span role="status">{results.length} {results.length === 1 ? 'term' : 'terms'}</span>
        {(query || category || letter) && (
          <button type="button" onClick={clearFilters}><X size={15} aria-hidden="true" />Clear filters</button>
        )}
      </div>
      {showTop && (
        <button className="definitions-top" type="button" aria-label="Back to top"
          onClick={() => {
            window.scrollTo(0, 0);
            heading.current.focus({ preventScroll: true });
          }}>
          <ArrowUp size={20} aria-hidden="true" />
        </button>
      )}
      {results.length === 0 ? (
        <p className="definitions-empty">No matching terms. Try a different spelling or clear the filters.</p>
      ) : (
        <dl className="definitions-list">
          {results.map(({ term, aliases, definition, category: termCategory }) => (
            <div key={term}>
              <dt>
                <span>{term}</span>
                <small>{termCategory}</small>
              </dt>
              <dd>
                {aliases && <span className="definitions-aliases">{aliases.join(' · ')}</span>}
                {definition}
                {demos[term]?.length > 0 && (
                  <div className="definition-demos">
                    {demos[term].map(({ page, id, label }) => {
                      const href = `#${page}/${id}`;
                      const Icon = page === 'lab' ? ScanEye : CirclePlay;
                      return (
                        <a key={href} href={href} ref={saved?.term === term && saved.href === href ? returnLink : null}
                          onClick={event => {
                            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                            visit.current = { query, category, letter, term, href, scrollY: window.scrollY };
                          }}>
                          <Icon size={17} aria-hidden="true" />
                          <span>{page === 'lab' ? 'Lab' : 'Training'}</span>
                          {label}
                        </a>
                      );
                    })}
                  </div>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

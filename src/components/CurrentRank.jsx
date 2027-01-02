import { beltColors, beltLabels } from '../data/curriculum.js';
import './CurrentRank.css';

export default function CurrentRank({ belt, stripes, compact = false }) {
  return (
    <span className="leaderboard-rank">
      <span className="leaderboard-belt" aria-hidden="true" style={{ '--belt-color': beltColors[belt] }}>
        <span>{Array.from({ length: stripes }, (_, n) => <i key={n} />)}</span>
      </span>
      <span>{beltLabels[belt]}{(!compact || stripes > 0) && ` · ${stripes} ${stripes === 1 ? 'stripe' : 'stripes'}`}</span>
    </span>
  );
}

// The displacement falls off between the rib cage and hips. Both hands ride
// with the chest, with a little more motion near the wrists. The lower part
// of the image comes straight from the original composition.
function shoulderField(lead) {
  const direction = lead ? '#12d8ff' : '#efd8ff';
  const wrist = lead ? '#30b8ff' : '#d3b8ff';
  const hip = lead ? '#648f80' : '#9c8f80';
  const map = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none">
    <defs>
      <linearGradient id="torso" x2="0" y2="1">
        <stop offset="0" stop-color="${direction}"/><stop offset=".33" stop-color="${direction}"/>
        <stop offset=".48" stop-color="${hip}"/><stop offset=".59" stop-color="#808080"/>
      </linearGradient>
      <radialGradient id="arm" cx="${lead ? '.83' : '.17'}" cy=".36" r=".18">
        <stop stop-color="${wrist}"/><stop offset="1" stop-color="${wrist}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <path fill="url(#torso)" d="M0 0h100v100H0z"/><path fill="url(#arm)" d="M0 0h100v100H0z"/>
  </svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(map);
}

const actors = [
  { role: 'lead', x: 0, field: shoulderField(true), duration: '3.3s', scales: '0;.013;0;-.009;0' },
  { role: 'other', x: .5, field: shoulderField(false), duration: '3.9s', scales: '0;-.010;0;.013;0' },
];

export default function StandingIdleFilter({ id }) {
  return <svg width="0" height="0" className="standing-idle-filter" aria-hidden="true">
    <filter id={id} x="0" y="0" width="1" height="1" filterUnits="objectBoundingBox" primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
      {actors.map(({ role, x, field, duration, scales }) => [
        <feImage key={role + '-field'} x={x} y="0" width=".5" height="1" preserveAspectRatio="none" href={field} result={role + '-field'} />,
        <feDisplacementMap key={role} x={x} y="0" width=".5" height=".66" in="SourceGraphic" in2={role + '-field'} xChannelSelector="R" yChannelSelector="G" scale="0" result={role}>
          <animate attributeName="scale" values={scales} dur={duration} repeatCount="indefinite" calcMode="spline"
            keyTimes="0;.25;.5;.75;1" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1;.4 0 .6 1" />
        </feDisplacementMap>,
      ])}
      <feMerge><feMergeNode in="SourceGraphic" /><feMergeNode in="lead" /><feMergeNode in="other" /></feMerge>
    </filter>
  </svg>;
}

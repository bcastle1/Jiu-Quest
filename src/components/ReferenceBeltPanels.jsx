// These stills have fixed white belts. Trace only the exposed part of
// one tail per athlete, stopping at the foreground leg, sleeve or hand. The
// multiply blend keeps the fabric's shading and stitch lines on the panel.
const panels = {
  standing: [
    'M416 518 L429 507 Q458 536 465 566 L457 568 Q447 554 431 541 Q423 527 416 518Z',
    'M1082 576 L1115 579 L1107 648 L1074 645Z',
  ],
  kneeling: [
    'M427 713 L445 702 Q467 726 481 758 L467 766 L455 756 Q441 731 427 713Z',
    'M1028 748 L1054 764 L1034 791 Q1015 807 1001 822 L988 814Z',
  ],
  'guard-top': ['M576 657 L604 651 Q613 672 618 700 Q596 690 580 679Z'],
  'half-guard-top': ['M585 473 L607 481 L589 495 L569 503 Q575 487 585 473Z'],
  'side-top': ['M800 560 L824 548 L850 590 L822 602Z'],
  'mount-top': ['M905 609 L925 601 Q944 628 950 661 L927 642 Q915 626 905 609Z'],
  'back-control': ['M685 666 L718 649 Q735 677 744 707 L707 719 Q697 685 685 666Z'],
  'turtle-top': ['M534 528 L562 539 L549 573 Q532 574 515 580Z'],
  'seated-guard': [
    'M462 479 L470 473 L481.5 492 L478 500Z',
    'M730.5 292 L734.5 291 L733.5 303 L730.5 303Z',
  ],
};

export default function ReferenceBeltPanels({ position }) {
  const paths = panels[position];
  if (!paths) return null;
  const viewBox = position === 'seated-guard' ? '0 0 1220 686' : '0 0 1448 1086';
  return <svg className="reference-belt-panels" viewBox={viewBox} aria-hidden="true">
    {paths.map(d => <path key={d} d={d} />)}
  </svg>;
}

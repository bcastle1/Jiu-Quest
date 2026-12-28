import { useId } from 'react';
import { MAX_STRIPES } from '../beltProgress.js';
import { beltColors } from '../data/curriculum.js';

// The Lab lead wears blue pants. In seated guard the lead is standing on
// the right. The other athlete is seated. Trace the exposed cloth, including
// the knot and both tails. A sleeve, hand or leg can hide the whole rank bar.
// Tape coordinates are [top centre x, y, angle, length] in each source image.
const belts = {
  standing: {
    lead: {
      cloth: 'M205 406 L223 372 Q226 368 231 370 C277 393 350 418 390 458 C409 454 420 474 415 490 Q462 533 467 581 Q448 557 431 541 L401 500 L402 517 L380 495 L380 484 Q316 441 205 406Z',
      panel: 'M416 518 L429 507 Q458 536 465 566 L457 568 Q447 554 431 541 Q423 527 416 518Z',
      tape: [423, 512, -37, 60],
    },
    other: {
      cloth: 'M1057 486 L1069 486 Q1073 478 1101 482 C1166 457 1249 412 1237 385 Q1243 386 1245 392 L1261 422 C1265 448 1164 494 1117 506 Q1119 545 1106 656 L1072 653 L1090 516 Q1078 521 1071 509 Q1047 555 1032 617 L1006 610 Q1027 532 1059 493Z',
      panel: 'M1082 576 L1115 579 L1107 648 L1074 645Z',
      tape: [1099, 577, 6, 70],
    },
  },
  kneeling: {
    lead: {
      cloth: 'M190 593 L205 558 Q207 553 211 554 C275 584 335 606 387 643 Q403 635 414 647 Q421 658 418 673 Q457 708 485 767 L474 773 L455 756 Q434 715 409 689 L425 732 L392 697 Q372 684 375 673 Q307 637 190 593Z',
      panel: 'M427 713 L445 702 Q467 726 481 758 L467 766 L455 756 Q441 731 427 713Z',
      tape: [436, 707, -33, 63],
    },
    other: {
      cloth: 'M1040 670 L1051 672 Q1064 665 1084 675 C1136 655 1256 604 1245 581 Q1248 581 1251 585 L1269 619 C1269 642 1144 696 1096 706 L1034 791 Q1015 807 1000 825 L986 820 Q1029 743 1054 709 L1050 707 Q1004 751 973 816 L952 806 Q991 729 1039 686Z',
      panel: 'M1028 748 L1054 764 L1034 791 Q1015 807 1001 822 L988 814Z',
      tape: [1041, 756, 32, 70],
    },
  },
  'guard-top': {
    lead: {
      cloth: 'M392 507 C424 535 535 573 575 605 L618 649 L610 659 L618 700 Q596 690 580 679 L576 649 L509 614 C467 580 422 541 383 535Z M618 650 L701 705 L697 720Z',
      panel: 'M576 657 L604 651 Q613 672 618 700 Q596 690 580 679Z',
      tape: [590, 654, -16, 34],
    },
    other: {
      cloth: 'M700 732 Q703 752 716 763 C691 811 674 898 710 959 L673 959 C637 929 646 796 700 732Z',
    },
  },
  'half-guard-top': {
    lead: {
      cloth: 'M619 273 C570 298 610 419 669 485 L668 496 Q633 490 616 474 L589 495 L569 503 Q580 477 601 451 C555 365 550 302 581 290Z',
      panel: 'M585 473 L607 481 L589 495 L569 503 Q575 487 585 473Z',
      tape: [596, 477, 34, 25],
    },
    other: {
      cloth: 'M854 544 Q920 530 942 601 Q951 607 952 632 L915 630 L915 620 L900 606 Q888 565 854 544Z M923 713 Q948 728 961 730 Q973 787 941 830 L902 830 Q939 795 923 713Z',
    },
  },
  'side-top': {
    lead: {
      cloth: 'M612 220 Q613 216 616 217 L649 219 C633 261 638 372 661 456 L631 461 C610 444 592 285 612 220Z',
    },
    other: {
      cloth: 'M657 558 L661 530 Q687 510 766 516 Q786 506 806 515 L805 519 Q880 510 902 533 L904 559 Q887 547 822 546 L854 598 L827 611 Q810 586 800 553 Q790 560 778 552 L748 611 L719 599 Q731 570 750 545 Q676 541 657 558Z',
      panel: 'M800 560 L824 548 L850 590 L822 602Z',
      tape: [812, 554, -28, 48],
    },
  },
  'mount-top': {
    lead: {
      cloth: 'M643 499 Q660 521 721 541 Q729 568 745 596 Q638 555 632 540Z M743 607 Q757 607 780 642Z M880 562 L900 568 C929 599 946 633 951 666 L927 642Z',
      panel: 'M905 609 L925 601 Q944 628 950 661 L927 642 Q915 626 905 609Z',
      tape: [915, 605, -30, 53],
    },
    other: {
      cloth: 'M530 820 Q530 741 584 677 L596 721 Q575 764 569 812Z',
    },
  },
  'back-control': {
    lead: {
      cloth: 'M242 562 Q258 557 295 556 L275 595 Q257 596 242 602Z',
    },
    other: {
      cloth: 'M542 605 Q599 597 641 601 Q680 586 709 600 Q748 597 750 635 L769 643 Q737 632 710 634 C734 664 743 697 750 728 L744 731 Q734 702 714 725 L709 725 Q684 648 651 641 L618 641 L594 646Z',
      panel: 'M685 666 L718 649 Q735 677 744 707 L707 719 Q697 685 685 666Z',
      tape: [702, 658, -24, 59],
    },
  },
  'turtle-top': {
    lead: {
      cloth: 'M529 259 C461 285 501 413 568 478 L568 516 L549 573 Q532 574 515 580 Q531 533 550 497 C455 423 430 320 483 274 Q509 261 529 259Z',
      panel: 'M534 528 L562 539 L549 573 Q532 574 515 580Z',
      tape: [548, 534, 22, 43],
    },
    other: {
      cloth: 'M986 423 Q1036 415 1068 444 Q1057 459 1061 481 Q1066 496 1078 479 L1086 502 C1114 624 1014 666 971 749 C1002 669 1056 613 1051 520 Q1046 425 986 423Z',
    },
  },
  'seated-guard': {
    lead: {
      cloth: 'M728.5 271 L813.5 249.5 L817.5 267.5 L735 289 L733.5 304 L730 304 L731 289Z',
      panel: 'M730.5 292 L734.5 291 L733.5 303 L730.5 303Z',
      tape: [732, 291.5, 3, 11.5],
    },
    other: {
      cloth: 'M381 484 Q392 481 399 477 Q401 487 406 493 Q385 494 381 484Z M471 453 Q482 457 491 465 L487 475 Q477 465 468 461Z M460 479 L468 469 Q477 481 482 493 L478 503 Q470 485 460 479Z',
      panel: 'M462 479 L470 473 L481.5 492 L478 500Z',
      tape: [466, 476, -32, 25],
    },
  },
};

function ReferenceBelt({ layout, rank, side }) {
  const id = useId();
  const { cloth, panel, tape } = layout;
  const [x, y, angle, length] = tape ?? [0, 0, 0, 0];
  const step = length / (MAX_STRIPES + .5);
  return <g data-side={side} data-belt={rank.belt} data-stripes={rank.stripes}>
    <path d={cloth} fill={beltColors[rank.belt]} />
    {panel && <>
      <path className="reference-rank-bar" d={panel} />
      {rank.stripes > 0 && <>
        <clipPath id={id}><path d={panel} /></clipPath>
        <g clipPath={`url(#${id})`}>
          <g transform={`translate(${x} ${y}) rotate(${angle})`} fill="#fff9ee">
            {Array.from({ length: rank.stripes }, (_, index) =>
              <rect key={index} x="-40" y={step * (index + .45)} width="80" height={step * .56} />)}
          </g>
        </g>
      </>}
    </>}
  </g>;
}

// Multiply the entire drawing once. The original folds and stitching light
// the colored cloth, the black backing and the white strips independently.
export default function ReferenceBeltPanels({ position, playerLeads, fighterBelt, opponentBelt }) {
  const layout = belts[position];
  if (!layout) return null;
  const viewBox = position === 'seated-guard' ? '0 0 1220 686' : '0 0 1448 1086';
  return <svg className="reference-belt-panels" viewBox={viewBox} aria-hidden="true">
    <ReferenceBelt layout={layout.lead} side={playerLeads ? 'fighter' : 'opponent'} rank={playerLeads ? fighterBelt : opponentBelt} />
    <ReferenceBelt layout={layout.other} side={playerLeads ? 'opponent' : 'fighter'} rank={playerLeads ? opponentBelt : fighterBelt} />
  </svg>;
}

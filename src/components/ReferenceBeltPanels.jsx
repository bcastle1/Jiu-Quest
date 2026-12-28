import { useLayoutEffect, useRef } from 'react';
import { MAX_STRIPES } from '../beltProgress.js';
import { beltColors } from '../data/curriculum.js';

// The Lab lead wears blue pants. In seated guard the lead is standing on
// the right. The other athlete is seated. Trace the exposed cloth, including
// the knot and both tails. A sleeve, hand or leg can hide the whole rank bar.
// Tape coordinates are [top centre x, y, angle, length] in each source image.
const belts = {
  standing: {
    lead: {
      cloth: 'M205 407 L223 372 Q226 368 231 370 C277 393 350 418 390 458 C409 454 420 474 415 490 Q462 533 467 581 Q448 557 431 541 L401 500 L402 517 L379 496 L379 485 Q316 442.5 205 407Z',
      panel: 'M416 518 L429 507 Q458 536 465 566 L457 568 Q447 554 431 541 Q423 527 416 518Z',
      tape: [423, 512, -37, 60],
    },
    other: {
      cloth: 'M1057 486 L1069 486 Q1073 478 1101 482 C1166 457 1249 412 1236 385 Q1243 386 1245 392 L1261 422 C1265 448 1164 494 1117 506 Q1119 545 1107 656 L1072 653 L1089 516 Q1078 521 1072 509 Q1049.8 555 1032.6 617 L1006 610 Q1027 532 1059 493Z',
      panel: 'M1082 576 L1115 579 L1107 648 L1074 645Z',
      tape: [1099, 577, 6, 70],
    },
  },
  kneeling: {
    lead: {
      cloth: 'M190 593 L205 558 Q207 553 211 554 C275 584 335 606 387 643 Q403 635 414 647 Q421 658 418 673 Q457 708 485 767 L474 773 L455 756 Q433 715 408 689 L426 733 L389 700 Q372 684 375 674 Q307 638 190 594Z',
      panel: 'M427 713 L445 702 Q467 726 481 758 L467 766 L455 756 Q441 731 427 713Z',
      tape: [436, 707, -33, 63],
    },
    other: {
      cloth: 'M1040 670 L1051 672 Q1064 665 1084 675 C1136 655 1256 604 1245 581 Q1248 581 1251 585 L1269 619 C1269 642 1144 696 1096 706 L1034 791 Q1015 807 1000 825 L986 820 Q1029 743 1054 709 L1052 706 Q1008 751 973 816 L952 806 Q990 729 1039 685Z',
      panel: 'M1028 748 L1054 764 L1034 791 Q1015 807 1001 822 L988 814Z',
      tape: [1041, 756, 32, 70],
    },
  },
  'guard-top': {
    lead: {
      cloth: 'M392 507 C424 535 535 573 575 605 L618 649 L610 659 L618 700 Q596 690 579 679 L576 649 L509 614 C467 580 422 541 383 535Z M618 650 L701 705 L696 720 Q660 683 618 658Z',
      panel: 'M576 657 L604 651 Q613 672 618 700 Q596 690 580 679Z',
      tape: [590, 654, -16, 34],
    },
    other: {
      cloth: 'M700 732 Q703 752 716 763 C696 811 674 898 710 959 L673 959 C635 929 644 796 700 732Z',
    },
  },
  'half-guard-top': {
    lead: {
      cloth: 'M620 271 C573 298 610 419 669 485 L669 497 Q633 491 616 474 L590 496 L569 503 Q580 477 601 451 C555 365 550 302 581 290Z',
      panel: 'M585 473 L607 481 L589 495 L569 503 Q575 487 585 473Z',
      tape: [596, 477, 34, 25],
    },
    other: {
      cloth: 'M854 544 Q920 530 942 601 Q951 607 952 632 L915 630 L915 620 L900 606 Q884.5 565 854 544Z M923 713 Q948 728 961 730 Q976 787 941 830 L902 830 Q939 795 923 713Z',
    },
  },
  'side-top': {
    lead: {
      cloth: 'M611.5 220 Q613 216 616 217 L649 219 C633 261 638 372 661 456 L631 461 C610 444 592 285 612 220Z',
    },
    other: {
      cloth: 'M657 558 L661 530 Q687 510 766 516 Q786 506 806 515 L805 519 Q880 510 902 533 L904 559 Q887 547 822 546 L854 598 L827 611 Q810 586 800 553 Q790 563 778 553 L749 612 L719 599 Q731 570 750 545 Q676 541 657 558Z',
      panel: 'M800 560 L824 548 L850 590 L822 602Z',
      tape: [812, 554, -28, 48],
    },
  },
  'mount-top': {
    lead: {
      cloth: 'M643 499 Q660 520 721 541 Q729 568 745 596 Q638 555 632 540Z M742 606 Q757 607 781 643 L775 639Z M878 562 L899 563 L901 569 C929 599 946 633 951 666 L925 642 Q898 594 878 562Z',
      panel: 'M905 609 L925 601 Q944 628 950 661 L927 642 Q915 626 905 609Z',
      tape: [915, 605, -30, 53],
    },
    other: {
      cloth: 'M530 820 Q530 741 584 677 L598 721 Q579 764 569 812Z',
    },
  },
  'back-control': {
    lead: {
      cloth: 'M241.5 562 Q258 557 295 556 L275 595 Q257 596 242 602Z',
    },
    other: {
      cloth: 'M542 605 Q599 597 641 601 Q680 586 709 600 Q752 594 756 633 L767 642 Q739 633 710 634 C734 664 744 697 750 728 L744 731 Q734 702 714 725 L709 725 Q684 649 651 644 L618 643 L594 646Z',
      panel: 'M685 666 L718 649 Q735 677 744 707 L707 719 Q697 685 685 666Z',
      tape: [702, 658, -24, 59],
    },
  },
  'turtle-top': {
    lead: {
      cloth: 'M530 259 C466 287 501 413 569 476 L569 516 L550 573 Q532 574 515 580 Q531 533 550 497 C455 423 430 320 483 274 Q509 261 529 259Z',
      panel: 'M534 528 L562 539 L549 573 Q532 574 515 580Z',
      tape: [548, 534, 22, 43],
    },
    other: {
      cloth: 'M986 423 Q1036 412 1068 444 Q1057 459 1061 481 Q1066 496 1080 478 L1088 503 C1114 624 1014 666 969 750 C979 681 1059 608 1050 520 Q1043 425 986 423Z',
    },
  },
  'seated-guard': {
    lead: {
      cloth: 'M728.5 272 Q770 259 813.5 250 L817.75 267 Q775 278 735 289 Q735.5 296 734 304 L730.75 304 L730.5 289 L731 288.5 L727.5 275.5 L728.5 274.5Z',
      panel: 'M730.5 291 L735 291 L734 303.5 L730.75 303.5Z',
      tape: [733, 291, 2, 12.5],
    },
    other: {
      cloth: 'M379 486 L382 485.5 L382 483.5 Q392 481 399 476.5 Q402 483 406.5 487 Q390 499 379 486Z M401 474.75 L408 468.5 Q410 477 412.5 483.25Z M471.5 452 Q484 458 491 465.5 L487.5 476.5 Q476 465.5 469 462Z M459.5 478.5 L466.75 470 Q475 477 482.5 493 L478.5 504 L477 504 Q470 489 459.5 478.5Z',
      panel: 'M475 454 L472 464 Q479 469 487.5 476.5 L491 465.5 Q485.5 460 475 454Z',
      tape: [472, 462, -67.5, 20],
    },
  },
};

function paintBelt(ctx, { cloth, panel, tape }, rank, overlap) {
  const wrap = new Path2D(cloth);
  ctx.fillStyle = beltColors[rank.belt];
  ctx.fill(wrap);
  // Cover the photographed white threads at the edge of the Lab wraps.
  // The seated reference already follows its smaller, mesh-derived outline.
  if (overlap) {
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke(wrap);
  }
  if (!panel) return;
  const bar = new Path2D(panel);
  ctx.fillStyle = '#242832';
  ctx.fill(bar);
  if (!rank.stripes) return;

  const [x, y, angle, length] = tape;
  const step = length / (MAX_STRIPES + .5);
  ctx.save();
  ctx.clip(bar);
  ctx.translate(x, y);
  ctx.rotate(angle * Math.PI / 180);
  ctx.fillStyle = '#fff9ee';
  for (let i = 0; i < rank.stripes; i++) ctx.fillRect(-40, step * (i + .45), 80, step * .56);
  ctx.restore();
}

// Compose on the source pixel grid, then scale the finished picture once.
// Scaling a white-belt photo and its overlay separately leaves a pale rim.
export default function ReferenceBeltPanels({ imageRef, position, playerLeads, fighterBelt, opponentBelt, style }) {
  const canvas = useRef(null);
  const layout = belts[position];
  const seated = position === 'seated-guard';
  const lead = playerLeads ? fighterBelt : opponentBelt;
  const other = playerLeads ? opponentBelt : fighterBelt;
  useLayoutEffect(() => {
    const photo = imageRef.current;
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !photo) return;
    function draw() {
      const { width, height } = ctx.canvas;
      ctx.save();
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      paintBelt(ctx, layout.lead, lead, !seated);
      paintBelt(ctx, layout.other, other, !seated);
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(photo, 0, 0, width, height);
      ctx.restore();
      // The original still supplies layout, alt text and the no-canvas fallback.
      photo.style.opacity = '0';
    }
    if (photo.complete && photo.naturalWidth) draw();
    else photo.addEventListener('load', draw, { once: true });
    return () => {
      photo.removeEventListener('load', draw);
      photo.style.opacity = '';
    };
  }, [imageRef, layout, seated, lead.belt, lead.stripes, other.belt, other.stripes]);

  if (!layout) return null;
  return <canvas ref={canvas} className="reference-belt-panels" style={style}
    data-position={position} data-lead={playerLeads ? 'fighter' : 'opponent'}
    width={seated ? 1220 : 1448} height={seated ? 686 : 1086} aria-hidden="true" />;
}

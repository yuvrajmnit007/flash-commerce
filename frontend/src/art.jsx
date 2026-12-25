import React from 'react';
import {
  BookOpen,
  Keyboard,
  Mouse,
  Cable,
  Smartphone,
  Wallet,
  ShoppingBasket,
  Box,
  Volleyball,
  Clock,
  Shirt,
  Dumbbell,
  Pencil,
  Footprints,
  Bed,
  Package,
  Briefcase,
} from 'lucide-react';

const kinds = [
  [/sneaker|running shoe|trainer/i, 'Fashion', 'runner', '#e1e8ff'],
  [/backpack|rucksack/i, 'Fashion', 'pack', '#ffdfbd'],
  [/desk lamp/i, 'Home', 'lamp', '#e5e1fa'],
  [/sunglasses/i, 'Fashion', 'shades', '#dfecce'],
  [/hoodie/i, 'Fashion', 'hood', '#f6d5e0'],
  [/notebook/i, 'Stationery', 'book', '#f6e7c6'],
  [/mug/i, 'Home', 'mug', '#d8e8fa'],
  [/bottle/i, 'Home', 'bottle', '#cceee2'],
  [/phone stand/i, 'Tech', Smartphone],
  [/keyboard/i, 'Tech', Keyboard],
  [/mouse/i, 'Tech', Mouse],
  [/cable/i, 'Tech', Cable],
  [/sleeve/i, 'Tech', Briefcase],
  [/pen /i, 'Stationery', Pencil],
  [/clock/i, 'Home', Clock],
  [/basket/i, 'Home', ShoppingBasket],
  [/bed|cushion/i, 'Home', Bed],
  [/wallet/i, 'Fashion', Wallet],
  [/football/i, 'Sports', Volleyball],
  [/rope|band|yoga/i, 'Sports', Dumbbell],
  [/socks/i, 'Fashion', Footprints],
  [/shirt|denim|cap/i, 'Fashion', Shirt],
  [/lunch|organizer/i, 'Home', Box],
  [/book/i, 'Stationery', BookOpen],
];
export const title = (p) => p.title.replace(/^\[[^\]]+\]\s*/, '');
export function kind(p) {
  const i = kinds.findIndex(([re]) => re.test(title(p)));
  const [, category, art, bg] = kinds[i] || [null, 'More', Package];
  return {
    category,
    art,
    bg: bg || ['#fce1c9', '#dae6ff', '#eadcf5', '#ddedda'][Math.abs(i) % 4],
    rank: i < 0 ? 50 : i,
  };
}
const drawings = {
  pack: (
    <>
      <path d="M85 55V37q0-35 40-25l16 8v28" fill="none" strokeWidth="11" />
      <path fill="#8c351b" d="M43 63q8-41 76-41 53-1 63 47l13 109q2 20-25 24l-112 3-26-20Z" />
      <path fill="#ec6932" d="M42 62q13-43 81-36 46 3 46 55l7 98q3 21-25 24H57q-26-2-25-24Z" />
      <path fill="#ff9258" d="M46 106q-6-65 60-68 65 0 51 70l-7 37-103-3Z" />
      <path fill="#f66a2b" d="M31 145q0-20 28-22h89q23 1 21 19l-2 39-16 13H53l-20-8Z" />
      <path fill="#fcad64" d="M32 142h135l-9 12H42Z" />
      <path fill="#ffecc5" d="m101 57 21 21-21 21-21-21Z" />
      <path d="M97 73v10m9-10v10M59 150v13M155 70v22M44 176h108" strokeDasharray="6 4" />
    </>
  ),
  lamp: (
    <>
      <path fill="#7970d3" d="m75 100 47 73 14-7-46-70 59-47-10-10Z" />
      <path fill="#fff" d="M77 164h76l15 26H56Z" />
      <path fill="#4136d8" d="M62 168q68-11 101 0l15 15q4 13-12 13H55q-20-3-6-15Z" />
      <circle cx="80" cy="98" r="13" fill="#ffe671" />
      <path fill="#ffe671" d="M114 31q9-26 32-5l20 18-30 33Z" />
      <path fill="#5140dc" d="M114 37q37-25 72 15l18 19-88 64-16-25q-19-45 14-73Z" />
      <ellipse cx="159" cy="102" rx="55" ry="15" transform="rotate(-36 159 102)" fill="#fff8ca" />
      <path fill="#ffe176" d="M143 117q22 25 36-26Z" />
      <path
        d="M170 141l6 14m15-27 15 9m-8-24h16M120 51q-16 11-15 26"
        stroke="#fff"
        fill="none"
        strokeWidth="7"
      />
    </>
  ),
  shades: (
    <g transform="rotate(-18 110 110)">
      <path fill="#2c3043" d="m16 86 122-37q23-4 27 14L41 100l119 2L67 51l-23 6 128 80 36-38-30-26Z" />
      <path
        fill="#222230"
        d="M6 78q62-9 104 5 46-12 104-3v20l-8 4q-9 62-50 53-28-2-39-48-7-8-14 0-9 51-49 48-36-3-42-56l-7-6Z"
      />
      <path
        fill="#394848"
        d="M24 94q34-6 67 3 5 37-28 48-34 3-39-51Zm105 4q29-9 66-4-5 49-31 51-32 3-35-47Z"
      />
      <path stroke="#c7ef98" strokeWidth="8" d="m39 127 26-29m-11 39 31-36m62 28 27-31" />
      <path stroke="white" d="M12 89h6m184 0h6" />
    </g>
  ),
  hood: (
    <>
      <path fill="#d03456" d="M61 65Q50 13 112 11q50 3 48 53l-48 25Z" />
      <path fill="#ff6990" d="m67 47 44 22 41-22 32 22 31 94-29 15-26-61 6 79H54l7-79-29 60-27-11 31-98Z" />
      <path fill="#d62b54" d="m73 156 13-22h48l14 25v14H74Z" />
      <path stroke="#fff" d="M102 69v41m17-41v31" />
      <path d="M57 179h105m22-13 28-11M9 157l26 11" fill="none" />
    </>
  ),
  book: (
    <g transform="rotate(12 110 110)">
      <rect fill="white" x="45" y="20" rx="9" width="135" height="184" />
      <rect x="38" y="13" rx="9" width="135" height="184" fill="#ffbe29" />
      <path d="M56 14v181m99-179v178" />
      <path fill="white" d="M73 58h67v41H73Z" />
      <path d="M83 72h47m-47 13h28" />
    </g>
  ),
  mug: (
    <>
      <path d="M140 73q100-8 40 67l-40 13" stroke="#171b2c" strokeWidth="26" fill="none" />
      <path d="M140 73q100-8 40 67l-40 13" stroke="#f4673a" strokeWidth="17" fill="none" />
      <path fill="#f4673a" d="M23 55q60-24 133 0v104q0 38-63 38t-70-38Z" />
      <ellipse cx="89" cy="55" rx="66" ry="18" fill="#fff4dc" />
      <circle cx="91" cy="131" r="31" fill="#ffef73" />
      <path d="M77 132q14 24 28 0m-20-17v8m12-8v8" fill="none" />
    </>
  ),
  bottle: (
    <g transform="rotate(12 110 110)">
      <rect x="88" y="9" width="44" height="38" rx="7" fill="#202334" />
      <path fill="#3b9185" d="M88 36h44q0 17 19 40v109q0 18-41 18t-41-18V76q19-23 19-40Z" />
      <path d="M73 79h74m-76 98h78M87 49h45" />
      <path d="M84 88v67" stroke="#92e3cf" strokeWidth="9" />
    </g>
  ),
};
export function Art({ p }) {
  const { art: Icon } = kind(p);
  const [failed, setFailed] = React.useState(null);
  if (p.imageUrl && failed !== p.imageUrl)
    return (
      <img
        className="illustration"
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(p.imageUrl)}
        src={p.imageUrl}
      />
    );
  if (Icon === 'runner') return <img className="illustration shoe" alt="" src="/art/runner.svg" />;
  if (typeof Icon !== 'string') return <Icon className="illustration lineart" strokeWidth={1.3} />;
  return (
    <svg
      className="illustration"
      aria-hidden="true"
      viewBox="0 0 220 220"
      stroke="#161a2d"
      strokeWidth="4"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {drawings[Icon]}
    </svg>
  );
}

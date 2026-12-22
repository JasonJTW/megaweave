// Renders the web client's SVG icon components to static SVG markup for the app, so both
// draw the same artwork from one source (client/app/components/icons/). Run it from
// mobile/ after an icon changes there; it needs the client's node_modules:
//
//   pnpm run sync-web-icons
//
// The package script bundles this file with the client's esbuild, then runs the bundle. Every
// import resolves through the client's node_modules: the icons and react-dom/server must
// share one React, or the icons that call hooks (ElfIcon) fail to render.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ComponentType } from "react";
import { createElement } from "../../client/node_modules/react";
import { renderToStaticMarkup } from "../../client/node_modules/react-dom/server";
import {
  ArrowLeft,
  ArrowUp,
  Calendar,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  EyeClosed,
  Heart,
  History,
  Languages,
  LogOut,
  MessageSquare,
  Minus,
  Monitor,
  Plus,
  QrCode,
  RefreshCcw,
  Save,
  Send,
  Settings,
  Share,
  Share2,
  Trash2,
  User,
  Users,
  X,
} from "../../client/node_modules/lucide-react";
import { siFacebook, siGoogle } from "../../client/node_modules/simple-icons";

import AcceptIcon from "../../client/app/components/icons/AcceptIcon";
import AddIcon from "../../client/app/components/icons/AddIcon";
import CancelIcon from "../../client/app/components/icons/CancelIcon";
import CommonShareFlowerIcon from "../../client/app/components/icons/CommonShareFlowerIcon";
import CommonShareMascotIcon from "../../client/app/components/icons/CommonShareMascotIcon";
import CommonShareWIcon from "../../client/app/components/icons/CommonShareWIcon";
import ContactProfileIcon from "../../client/app/components/icons/ContactProfileIcon";
import DeleteIcon from "../../client/app/components/icons/DeleteIcon";
import DirectMessageIcon from "../../client/app/components/icons/DirectMessageIcon";
import EditIcon from "../../client/app/components/icons/EditIcon";
import ElfFeedIcon from "../../client/app/components/icons/ElfFeedIcon";
import LinkIcon from "../../client/app/components/icons/LinkIcon";
import MessageIcon from "../../client/app/components/icons/MessageIcon";
import MochaIcon from "../../client/app/components/icons/MochaIcon";
import NancyIcon from "../../client/app/components/icons/NancyIcon";
import NotificationIcon from "../../client/app/components/icons/NotificationIcon";
import PrivateMessageIcon from "../../client/app/components/icons/PrivateMessageIcon";
import TagIcon from "../../client/app/components/icons/TagIcon";
import UnlockIcon from "../../client/app/components/icons/UnlockIcon";
import WazowskiIcon from "../../client/app/components/icons/WazowskiIcon";
import YellowMonkeyIcon from "../../client/app/components/icons/YellowMonkeyIcon";
import ChineseNewYearIcon1 from "../../client/app/components/icons/ChineseNewYearIcon1";
import ChineseNewYearIcon2 from "../../client/app/components/icons/ChineseNewYearIcon2";
import ChineseNewYearIcon3 from "../../client/app/components/icons/ChineseNewYearIcon3";
import ChineseNewYearIcon4 from "../../client/app/components/icons/ChineseNewYearIcon4";
import ChristmasSnowmanIcon from "../../client/app/components/icons/ChristmasSnowmanIcon";
import ChristmasSockIcon from "../../client/app/components/icons/ChristmasSockIcon";
import ChristmasStarIcon from "../../client/app/components/icons/ChristmasStarIcon";
import ChristmasTreeIcon from "../../client/app/components/icons/ChristmasTreeIcon";
import ClockIcon from "../../client/app/components/icons/ClockIcon";
import CommonShareIcon from "../../client/app/components/icons/CommonShareIcon";
import DragonBoatFestivalIcon1 from "../../client/app/components/icons/DragonBoatFestivalIcon1";
import DragonBoatFestivalIcon2 from "../../client/app/components/icons/DragonBoatFestivalIcon2";
import DragonBoatFestivalIcon3 from "../../client/app/components/icons/DragonBoatFestivalIcon3";
import DragonBoatFestivalIcon4 from "../../client/app/components/icons/DragonBoatFestivalIcon4";
import ElfIcon from "../../client/app/components/icons/ElfIcon";
import ExpandedIcon from "../../client/app/components/icons/ExpandedIcon";
import ExpandIcon from "../../client/app/components/icons/ExpandIcon";
import EyesIcon from "../../client/app/components/icons/EyesIcon";
import LocationIcon from "../../client/app/components/icons/LocationIcon";
import MenuIcon from "../../client/app/components/icons/MenuIcon";
import ReuseIcon from "../../client/app/components/icons/ReuseIcon";
import SearchIcon from "../../client/app/components/icons/SearchIcon";
import SeekBadgeExpiredIcon from "../../client/app/components/icons/SeekBadgeExpiredIcon";
import ShareBadgeExpiredIcon from "../../client/app/components/icons/ShareBadgeExpiredIcon";
import ShareBadgeIcon from "../../client/app/components/icons/ShareBadgeIcon";
import WeavingIcon from "../../client/app/components/icons/WeavingIcon";
import WishBadgeIcon from "../../client/app/components/icons/WishBadgeIcon";

const brandLogo = (path: string) =>
  `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path fill="currentColor" d="${path}"/></svg>`;

const components: Record<string, ComponentType<{ className?: string }>> = {
  accept: AcceptIcon,
  add: AddIcon,
  arrowLeft: ArrowLeft,
  arrowUp: ArrowUp,
  calendar: Calendar,
  cancel: CancelIcon,
  check: Check,
  checkCheck: CheckCheck,
  chevronDown: ChevronDown,
  chevronLeft: ChevronLeft,
  chevronRight: ChevronRight,
  chineseNewYear1: ChineseNewYearIcon1,
  chineseNewYear2: ChineseNewYearIcon2,
  chineseNewYear3: ChineseNewYearIcon3,
  chineseNewYear4: ChineseNewYearIcon4,
  christmasSnowman: ChristmasSnowmanIcon,
  christmasSock: ChristmasSockIcon,
  christmasStar: ChristmasStarIcon,
  christmasTree: ChristmasTreeIcon,
  clock: ClockIcon,
  clockOutline: Clock,
  commonShare: CommonShareIcon,
  commonShareFlower: CommonShareFlowerIcon,
  commonShareMascot: CommonShareMascotIcon,
  commonShareW: CommonShareWIcon,
  contactProfile: ContactProfileIcon,
  delete: DeleteIcon,
  directMessage: DirectMessageIcon,
  dragonBoat1: DragonBoatFestivalIcon1,
  dragonBoat2: DragonBoatFestivalIcon2,
  dragonBoat3: DragonBoatFestivalIcon3,
  dragonBoat4: DragonBoatFestivalIcon4,
  edit: EditIcon,
  elf: ElfIcon,
  elfFeed: ElfFeedIcon,
  expand: ExpandIcon,
  expanded: ExpandedIcon,
  externalLink: ExternalLink,
  eye: Eye,
  eyeClosed: EyeClosed,
  eyes: EyesIcon,
  heart: Heart,
  heartFilled: () => createElement(Heart, { fill: "currentColor" }),
  history: History,
  languages: Languages,
  link: LinkIcon,
  location: LocationIcon,
  logOut: LogOut,
  menu: MenuIcon,
  message: MessageIcon,
  messageSquare: MessageSquare,
  minus: Minus,
  mocha: MochaIcon,
  monitor: Monitor,
  nancy: NancyIcon,
  notification: NotificationIcon,
  plus: Plus,
  privateMessage: PrivateMessageIcon,
  qrCode: QrCode,
  refresh: RefreshCcw,
  reuse: ReuseIcon,
  save: Save,
  search: SearchIcon,
  seekBadgeExpired: SeekBadgeExpiredIcon,
  send: Send,
  settings: Settings,
  share: Share,
  share2: Share2,
  shareBadge: ShareBadgeIcon,
  shareBadgeExpired: ShareBadgeExpiredIcon,
  tag: TagIcon,
  trash: Trash2,
  unlock: UnlockIcon,
  user: User,
  users: Users,
  wazowski: WazowskiIcon,
  weaving: WeavingIcon,
  wishBadge: WishBadgeIcon,
  x: X,
  yellowMonkey: YellowMonkeyIcon,
};

const icons: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(components).map(([name, Icon]) => [
      name,
      renderToStaticMarkup(createElement(Icon)),
    ]),
  ),
  facebook: brandLogo(siFacebook.path),
  google: brandLogo(siGoogle.path),
};

const out = resolve(process.cwd(), "src/components/icons/web-icons.ts");
writeFileSync(
  out,
  `// Generated by scripts/sync-web-icons.tsx from client/app/components/icons/. Do not edit.
// prettier-ignore
export const WEB_ICONS = ${JSON.stringify(icons, null, 2)} as const;

export type WebIconName = keyof typeof WEB_ICONS;
`,
);
console.log(`Wrote ${Object.keys(icons).length} icons to ${out}`);

/**
 * The planner's sticker catalogue: native emoji and rubber-stamp labels.
 *
 * Emoji are the platform's own glyphs (Apple Color Emoji on macOS, Segoe UI Emoji on Windows),
 * so there is nothing to download, license or bundle, and a sticker looks like the emoji the user
 * types everywhere else. The set stays within Emoji 12 so every glyph also renders on Windows 10,
 * and leaves out regional flags, which Windows draws as two letters.
 *
 * Stamps are text badges ("DONE", "URGENT") the board draws like a rubber stamp in one of the
 * whiteboard palette colours (components/flow/shapes.tsx PALETTE).
 *
 * Pure data plus the helpers the picker and the board share (search scoring, default sizes, stamp
 * ink), so all of it can be tested without React and imported by the board without the picker.
 */

export interface StickerDef {
  id: string;
  kind: "emoji" | "stamp";
  emoji?: string;
  stamp?: { label: string; color: string };
  name: string;
  keywords: string[];
  category: string;
}

export type EmojiCategory =
  | "planner"
  | "smileys"
  | "people"
  | "work"
  | "nature"
  | "food"
  | "travel"
  | "activities"
  | "symbols"
  | "arrows";

/** The emoji sections, in picker order. `icon` is the glyph on the picker's category bar. */
export const STICKER_CATEGORIES: { key: EmojiCategory; label: string; icon: string }[] = [
  { key: "planner", label: "Planner essentials", icon: "📌" },
  { key: "smileys", label: "Smileys", icon: "😀" },
  { key: "people", label: "Hands & people", icon: "👋" },
  { key: "work", label: "Work & tech", icon: "💻" },
  { key: "nature", label: "Nature & weather", icon: "🌿" },
  { key: "food", label: "Food", icon: "🍕" },
  { key: "travel", label: "Travel & places", icon: "✈️" },
  { key: "activities", label: "Activities & celebration", icon: "🎉" },
  { key: "symbols", label: "Symbols & shapes", icon: "💠" },
  { key: "arrows", label: "Arrows & markers", icon: "➡️" },
];

/** [emoji, name, extra search words]. The name's own words are searched too. */
type Row = [string, string, string];

const EMOJI: Record<EmojiCategory, Row[]> = {
  planner: [
    ["📌", "Pushpin", "pin important pinned"],
    ["📍", "Round pin", "location place map marker"],
    ["📅", "Calendar", "date day schedule event"],
    ["🗓️", "Spiral calendar", "plan month week schedule"],
    ["📆", "Tear-off calendar", "date deadline due"],
    ["✅", "Done", "check complete tick finished yes"],
    ["☑️", "Checkbox", "todo task tick check"],
    ["✔️", "Check mark", "ok yes tick approved"],
    ["❌", "Cross", "no cancel wrong failed delete"],
    ["⏰", "Alarm clock", "reminder time wake due"],
    ["⏳", "Hourglass", "waiting pending time in progress"],
    ["⌛", "Time's up", "deadline hourglass done late"],
    ["⏱️", "Stopwatch", "timer sprint time track"],
    ["🕒", "Three o'clock", "time meeting hour"],
    ["🎯", "Target", "goal aim focus objective kpi"],
    ["🔥", "Fire", "hot trending streak urgent viral"],
    ["💡", "Idea", "lightbulb insight tip thought"],
    ["🚀", "Rocket", "launch ship go release growth"],
    ["📝", "Memo", "note write draft brief"],
    ["✏️", "Pencil", "edit write draft"],
    ["🖊️", "Pen", "write sign ink"],
    ["📊", "Bar chart", "stats report data analytics"],
    ["📈", "Chart going up", "growth increase rank traffic up"],
    ["📉", "Chart going down", "decline drop loss down"],
    ["⭐", "Star", "favourite favorite important rating"],
    ["🌟", "Glowing star", "highlight shine featured"],
    ["❗", "Exclamation", "important alert attention"],
    ["❓", "Question", "ask unsure help unknown"],
    ["‼️", "Double exclamation", "very important urgent"],
    ["🔔", "Bell", "reminder notify notification alert"],
    ["🎉", "Party popper", "celebrate launch done congrats"],
    ["🏆", "Trophy", "win award winner achievement"],
    ["🥇", "Gold medal", "first best winner top"],
    ["💰", "Money bag", "revenue budget sales income"],
    ["💵", "Dollar note", "cash payment money price"],
    ["🧠", "Brain", "think idea smart memory"],
    ["🔗", "Link", "url backlink connect chain"],
    ["📣", "Megaphone", "announce promote campaign marketing"],
    ["📢", "Loudspeaker", "announcement broadcast news"],
    ["📎", "Paperclip", "attach attachment file"],
    ["🗂️", "Card dividers", "organise organize folders index"],
    ["📁", "Folder", "files project directory"],
    ["🏁", "Chequered flag", "finish complete end race"],
    ["🚩", "Red flag", "issue warning problem risk"],
    ["🔒", "Locked", "private secure closed"],
    ["🔑", "Key", "access password login"],
    ["🧩", "Puzzle piece", "part solve fit piece"],
    ["🔄", "Update", "refresh sync recurring cycle"],
    ["♻️", "Recycle", "repurpose reuse evergreen content"],
  ],
  smileys: [
    ["😀", "Grinning face", "happy smile"],
    ["😃", "Big smile", "happy joy"],
    ["😄", "Smiling eyes", "happy laugh"],
    ["😁", "Beaming face", "grin happy"],
    ["😆", "Laughing", "lol haha"],
    ["😅", "Sweat smile", "phew relief nervous"],
    ["😂", "Tears of joy", "lol funny laugh"],
    ["🤣", "Rolling on the floor", "rofl lol funny"],
    ["🙂", "Slight smile", "ok fine"],
    ["😉", "Wink", "joke flirt"],
    ["😊", "Blushing smile", "happy pleased"],
    ["😇", "Halo", "innocent angel good"],
    ["🥰", "Smiling with hearts", "love adore"],
    ["😍", "Heart eyes", "love crush wow"],
    ["🤩", "Star-struck", "wow amazing excited"],
    ["😘", "Blowing a kiss", "love kiss"],
    ["😋", "Yum", "tasty delicious"],
    ["😎", "Cool", "sunglasses confident"],
    ["🤓", "Nerd", "geek smart"],
    ["🧐", "Monocle", "inspect review curious"],
    ["🤔", "Thinking", "hmm consider wonder"],
    ["🤨", "Raised eyebrow", "skeptical doubt suspicious"],
    ["😐", "Neutral face", "meh blank"],
    ["😑", "Expressionless", "unimpressed meh"],
    ["🙄", "Eye roll", "annoyed whatever"],
    ["😏", "Smirk", "sly smug"],
    ["😬", "Grimace", "awkward oops yikes"],
    ["😌", "Relieved", "calm peaceful"],
    ["😴", "Sleeping", "tired zzz sleep"],
    ["🤯", "Mind blown", "wow shock amazing"],
    ["🥳", "Partying face", "celebrate birthday party"],
    ["😢", "Crying", "sad tear"],
    ["😭", "Sobbing", "sad cry upset"],
    ["😤", "Determined", "huff triumph frustrated"],
    ["😡", "Angry", "mad rage"],
    ["😱", "Screaming", "shock fear omg"],
    ["😳", "Flushed", "embarrassed surprised"],
    ["🥺", "Pleading", "please puppy eyes"],
    ["🤗", "Hugging", "hug thanks warm"],
    ["🤫", "Shushing", "secret quiet hush"],
    ["🤐", "Zipped mouth", "secret confidential"],
    ["😷", "Face with mask", "sick ill"],
    ["🤒", "Feeling ill", "sick thermometer fever"],
    ["🤑", "Money face", "rich profit cash"],
    ["🤖", "Robot", "ai bot automation"],
    ["👻", "Ghost", "boo spooky"],
    ["💀", "Skull", "dead dying lol"],
  ],
  people: [
    ["👍", "Thumbs up", "like yes approve good"],
    ["👎", "Thumbs down", "dislike no bad"],
    ["👏", "Clapping", "applause bravo well done"],
    ["🙌", "Raised hands", "hooray celebrate yay"],
    ["🙏", "Folded hands", "please thanks pray"],
    ["👋", "Waving hand", "hello hi bye"],
    ["✌️", "Victory hand", "peace two"],
    ["🤞", "Fingers crossed", "hope luck wish"],
    ["🤝", "Handshake", "deal agreement partner collab"],
    ["👌", "OK hand", "perfect fine"],
    ["🤙", "Call me", "phone shaka"],
    ["💪", "Flexed biceps", "strong effort power"],
    ["✊", "Raised fist", "solidarity power"],
    ["👊", "Fist bump", "punch team"],
    ["☝️", "Index pointing up", "one point attention"],
    ["👉", "Pointing right", "next this here"],
    ["👈", "Pointing left", "back previous"],
    ["👆", "Pointing up", "above"],
    ["👇", "Pointing down", "below"],
    ["🤘", "Rock on", "metal horns"],
    ["🖐️", "Open hand", "stop five high five"],
    ["✋", "Raised hand", "stop wait"],
    ["✍️", "Writing hand", "write sign author"],
    ["👀", "Eyes", "look watch review see"],
    ["🗣️", "Speaking head", "talk speak voice"],
    ["👤", "Person", "user profile silhouette"],
    ["👥", "People", "team users audience group"],
    ["👩‍💻", "Technologist", "developer coder programmer"],
    ["🙋", "Raising hand", "volunteer question me"],
    ["🤷", "Shrug", "unsure whatever dunno"],
    ["🤦", "Facepalm", "oops mistake ugh"],
    ["🙆", "OK gesture", "yes agree"],
    ["🙅", "No gesture", "no stop refuse"],
    ["💁", "Tipping hand", "info help"],
    ["🏃", "Running", "fast hurry run"],
    ["🚶", "Walking", "walk slow"],
    ["🧘", "Meditating", "calm focus break yoga"],
    ["🕺", "Dancing", "dance party"],
    ["💃", "Dancer", "dance party"],
    ["🦸", "Superhero", "hero power save"],
    ["🧙", "Wizard", "magic mage"],
    ["👶", "Baby", "new born"],
  ],
  work: [
    ["💻", "Laptop", "computer work code"],
    ["🖥️", "Desktop computer", "monitor screen pc"],
    ["⌨️", "Keyboard", "type typing"],
    ["🖱️", "Computer mouse", "click"],
    ["📱", "Mobile phone", "smartphone app"],
    ["☎️", "Telephone", "call phone"],
    ["📞", "Phone receiver", "call"],
    ["📧", "E-mail", "email newsletter"],
    ["📨", "Incoming envelope", "email received"],
    ["✉️", "Envelope", "letter mail"],
    ["📬", "Mailbox", "inbox newsletter mail"],
    ["📤", "Outbox", "send sent"],
    ["📥", "Inbox", "receive received"],
    ["📋", "Clipboard", "checklist tasks list"],
    ["📄", "Page", "document doc file"],
    ["📑", "Bookmark tabs", "pages sections"],
    ["📚", "Books", "learn research library"],
    ["📖", "Open book", "read guide"],
    ["🔖", "Bookmark", "save saved"],
    ["🏷️", "Label", "tag price category"],
    ["🗃️", "Card file box", "archive records"],
    ["🖨️", "Printer", "print"],
    ["📷", "Camera", "photo picture"],
    ["🎥", "Movie camera", "video film record"],
    ["🎬", "Clapper board", "video production shoot"],
    ["🎙️", "Studio microphone", "podcast record audio"],
    ["🎧", "Headphones", "listen audio podcast"],
    ["📺", "Television", "tv show"],
    ["📡", "Satellite dish", "broadcast signal"],
    ["🔍", "Magnifying glass", "search seo find zoom"],
    ["🔎", "Magnifier tilted right", "search research seo"],
    ["🛠️", "Hammer and wrench", "tools fix build"],
    ["🔧", "Wrench", "fix settings repair"],
    ["⚙️", "Gear", "settings config"],
    ["🧰", "Toolbox", "kit tools"],
    ["🔌", "Plug", "integration connect power"],
    ["🔋", "Battery", "energy charge"],
    ["💾", "Floppy disk", "save"],
    ["🧮", "Abacus", "calculate count"],
    ["🗳️", "Ballot box", "vote poll"],
    ["💼", "Briefcase", "work business job client"],
    ["🏢", "Office building", "company business office"],
    ["📦", "Package", "ship product delivery box"],
    ["🧾", "Receipt", "invoice expense bill"],
    ["💳", "Credit card", "payment pay"],
    ["⚖️", "Balance scale", "legal compare justice"],
    ["🧪", "Test tube", "experiment test lab"],
    ["🔬", "Microscope", "research analyse analyze"],
    ["🧲", "Magnet", "attract lead magnet"],
  ],
  nature: [
    ["☀️", "Sun", "sunny summer bright"],
    ["🌤️", "Sun behind small cloud", "weather fair"],
    ["⛅", "Partly cloudy", "weather clouds"],
    ["☁️", "Cloud", "weather cloudy"],
    ["🌧️", "Rain", "weather rainy"],
    ["⛈️", "Thunderstorm", "weather storm"],
    ["🌩️", "Lightning", "weather storm"],
    ["❄️", "Snowflake", "winter cold snow"],
    ["☃️", "Snowman", "winter snow"],
    ["🌈", "Rainbow", "pride colour color"],
    ["🌙", "Crescent moon", "night evening"],
    ["⚡", "High voltage", "fast power energy lightning"],
    ["🌍", "Globe (Europe & Africa)", "world global earth international"],
    ["🌎", "Globe (Americas)", "world global earth"],
    ["🌏", "Globe (Asia & Australia)", "world global earth"],
    ["🌊", "Water wave", "ocean sea surf"],
    ["💧", "Droplet", "water drop"],
    ["🌱", "Seedling", "grow start new sprout"],
    ["🌿", "Herb", "green plant leaf"],
    ["🍀", "Four-leaf clover", "luck lucky"],
    ["🌸", "Cherry blossom", "spring flower"],
    ["🌻", "Sunflower", "summer flower"],
    ["🌹", "Rose", "love flower"],
    ["🌷", "Tulip", "spring flower"],
    ["🌵", "Cactus", "desert plant"],
    ["🌲", "Evergreen tree", "pine forest evergreen content"],
    ["🌳", "Tree", "forest nature"],
    ["🍁", "Maple leaf", "autumn fall"],
    ["🍂", "Fallen leaves", "autumn fall"],
    ["🍄", "Mushroom", "fungus"],
    ["🐝", "Honeybee", "busy bee"],
    ["🦋", "Butterfly", "change transform"],
    ["🐞", "Lady beetle", "ladybug bug"],
    ["🐛", "Bug", "issue caterpillar error"],
    ["🐢", "Turtle", "slow"],
    ["🐇", "Rabbit", "fast bunny"],
    ["🐶", "Dog", "pet puppy"],
    ["🐱", "Cat", "pet kitten"],
    ["🦊", "Fox", "clever"],
    ["🐼", "Panda", "google update algorithm"],
    ["🐧", "Penguin", "google update algorithm"],
    ["🦉", "Owl", "night wise"],
    ["🐙", "Octopus", "multitask"],
    ["🦄", "Unicorn", "startup magic rare"],
    ["🐘", "Elephant", "memory big"],
    ["🌋", "Volcano", "eruption explode"],
  ],
  food: [
    ["☕", "Coffee", "break morning cafe"],
    ["🍵", "Tea", "break green tea"],
    ["🧃", "Juice box", "drink"],
    ["🥤", "Cup with straw", "drink soda"],
    ["🍺", "Beer", "drinks pub"],
    ["🍷", "Wine", "drinks dinner"],
    ["🥂", "Clinking glasses", "cheers celebrate toast"],
    ["🍾", "Champagne", "celebrate launch pop"],
    ["🍕", "Pizza", "lunch dinner"],
    ["🍔", "Burger", "lunch fast food"],
    ["🌮", "Taco", "lunch mexican"],
    ["🍣", "Sushi", "japanese dinner"],
    ["🍜", "Noodles", "ramen soup"],
    ["🥗", "Salad", "healthy lunch"],
    ["🥪", "Sandwich", "lunch"],
    ["🍎", "Apple", "fruit healthy"],
    ["🍌", "Banana", "fruit"],
    ["🍓", "Strawberry", "fruit"],
    ["🍉", "Watermelon", "fruit summer"],
    ["🍋", "Lemon", "fruit sour"],
    ["🍇", "Grapes", "fruit"],
    ["🥑", "Avocado", "healthy"],
    ["🥕", "Carrot", "vegetable"],
    ["🥦", "Broccoli", "vegetable healthy"],
    ["🍞", "Bread", "bakery"],
    ["🥐", "Croissant", "breakfast bakery"],
    ["🥞", "Pancakes", "breakfast brunch"],
    ["🍳", "Cooking", "egg breakfast"],
    ["🍪", "Cookie", "biscuit snack"],
    ["🍩", "Doughnut", "donut snack"],
    ["🧁", "Cupcake", "sweet treat"],
    ["🍰", "Shortcake", "cake slice dessert"],
    ["🍫", "Chocolate bar", "sweet snack"],
    ["🍿", "Popcorn", "movie snack"],
    ["🍦", "Ice cream", "dessert summer"],
    ["🥨", "Pretzel", "snack"],
    ["🍽️", "Plate with cutlery", "dinner meal lunch"],
  ],
  travel: [
    ["✈️", "Airplane", "flight trip travel"],
    ["🛫", "Departure", "flight leave"],
    ["🛬", "Arrival", "flight land"],
    ["🚗", "Car", "drive road trip"],
    ["🚕", "Taxi", "cab ride"],
    ["🚌", "Bus", "commute"],
    ["🚆", "Train", "rail commute"],
    ["🚇", "Metro", "subway underground"],
    ["🚲", "Bicycle", "bike ride"],
    ["🛵", "Scooter", "moped ride"],
    ["🚢", "Ship", "cruise boat"],
    ["⛵", "Sailboat", "boat sailing"],
    ["🗺️", "World map", "plan route roadmap"],
    ["🧭", "Compass", "direction strategy navigate"],
    ["🏠", "House", "home"],
    ["🏡", "House with garden", "home"],
    ["🏫", "School", "education class"],
    ["🏥", "Hospital", "doctor health"],
    ["🏨", "Hotel", "stay booking"],
    ["🏪", "Convenience store", "shop local business"],
    ["🏛️", "Classical building", "museum government bank"],
    ["🏰", "Castle", "fortress"],
    ["🗽", "Statue of Liberty", "new york usa"],
    ["🗼", "Tokyo tower", "japan"],
    ["🌉", "Bridge at night", "city"],
    ["🏙️", "Cityscape", "city skyline"],
    ["🌆", "City at dusk", "sunset evening"],
    ["🏖️", "Beach", "holiday vacation summer"],
    ["🏝️", "Desert island", "holiday vacation"],
    ["🏔️", "Snowy mountain", "peak climb"],
    ["⛺", "Tent", "camping outdoors"],
    ["🎡", "Ferris wheel", "fair fun"],
    ["🧳", "Luggage", "packing trip suitcase"],
    ["🎫", "Ticket", "event pass"],
    ["🛂", "Passport control", "travel border"],
    ["🚦", "Traffic light", "status go wait stop"],
    ["🚧", "Construction", "wip in progress work"],
    ["⛽", "Fuel pump", "gas petrol"],
  ],
  activities: [
    ["🎊", "Confetti ball", "celebrate party"],
    ["🎈", "Balloon", "party birthday"],
    ["🎁", "Gift", "present giveaway"],
    ["🎀", "Ribbon", "bow gift"],
    ["🎂", "Birthday cake", "birthday anniversary"],
    ["🎄", "Christmas tree", "holiday xmas"],
    ["🎃", "Jack-o'-lantern", "halloween pumpkin"],
    ["🎆", "Fireworks", "new year celebrate"],
    ["🎇", "Sparkler", "celebrate"],
    ["🧨", "Firecracker", "boom launch"],
    ["🎗️", "Reminder ribbon", "awareness cause"],
    ["🏅", "Sports medal", "award achievement"],
    ["🥈", "Silver medal", "second"],
    ["🥉", "Bronze medal", "third"],
    ["⚽", "Football", "soccer sport"],
    ["🏀", "Basketball", "sport"],
    ["🏈", "American football", "sport"],
    ["⚾", "Baseball", "sport"],
    ["🎾", "Tennis", "sport"],
    ["🏐", "Volleyball", "sport"],
    ["🏓", "Ping pong", "table tennis"],
    ["⛳", "Golf", "sport"],
    ["🏋️", "Weightlifting", "gym workout exercise"],
    ["🚴", "Cycling", "bike exercise"],
    ["🏊", "Swimming", "swim exercise"],
    ["🧗", "Climbing", "climb challenge"],
    ["🎮", "Video game", "gaming controller"],
    ["🎲", "Game die", "dice chance"],
    ["♟️", "Chess pawn", "strategy"],
    ["🧸", "Teddy bear", "toy"],
    ["🎨", "Artist palette", "art design creative"],
    ["🎭", "Performing arts", "theatre theater drama"],
    ["🎤", "Microphone", "speaker talk karaoke"],
    ["🎸", "Guitar", "music"],
    ["🎹", "Piano", "music keys"],
    ["🥁", "Drum", "music beat"],
    ["🎵", "Musical note", "music song"],
    ["🎶", "Musical notes", "music song"],
    ["📸", "Camera with flash", "photo shoot"],
    ["🎟️", "Admission tickets", "event conference"],
    ["🎪", "Circus tent", "event show"],
    ["🎳", "Bowling", "strike"],
  ],
  symbols: [
    ["❤️", "Red heart", "love like"],
    ["🧡", "Orange heart", "love"],
    ["💛", "Yellow heart", "love"],
    ["💚", "Green heart", "love"],
    ["💙", "Blue heart", "love"],
    ["💜", "Purple heart", "love"],
    ["🖤", "Black heart", "love"],
    ["🤍", "White heart", "love"],
    ["💔", "Broken heart", "sad heartbreak"],
    ["💯", "Hundred points", "perfect full score"],
    ["✨", "Sparkles", "new magic shiny"],
    ["💥", "Collision", "boom impact"],
    ["💫", "Dizzy", "star"],
    ["💬", "Speech balloon", "comment chat reply"],
    ["💭", "Thought balloon", "think idea"],
    ["⚠️", "Warning", "caution alert risk"],
    ["🚫", "Prohibited", "no ban not allowed"],
    ["⛔", "No entry", "stop blocked"],
    ["🛑", "Stop sign", "stop halt"],
    ["ℹ️", "Information", "info about"],
    ["✳️", "Asterisk", "note footnote"],
    ["❇️", "Sparkle", "new"],
    ["⭕", "Hollow circle", "ring o"],
    ["🔴", "Red circle", "dot status live"],
    ["🟠", "Orange circle", "dot status"],
    ["🟡", "Yellow circle", "dot status"],
    ["🟢", "Green circle", "dot status online go"],
    ["🔵", "Blue circle", "dot status"],
    ["🟣", "Purple circle", "dot status"],
    ["⚫", "Black circle", "dot"],
    ["⚪", "White circle", "dot"],
    ["🟥", "Red square", "block"],
    ["🟧", "Orange square", "block"],
    ["🟨", "Yellow square", "block"],
    ["🟩", "Green square", "block"],
    ["🟦", "Blue square", "block"],
    ["🟪", "Purple square", "block"],
    ["🔶", "Orange diamond", "shape"],
    ["🔷", "Blue diamond", "shape"],
    ["🔺", "Red triangle", "shape up"],
    ["💎", "Gem", "premium value diamond"],
    ["👑", "Crown", "king queen best vip"],
    ["♾️", "Infinity", "forever unlimited"],
    ["➕", "Plus", "add more"],
    ["➖", "Minus", "remove less"],
    ["🆕", "New button", "new fresh"],
    ["🆓", "Free button", "free"],
    ["🆗", "OK button", "ok"],
    ["🆒", "Cool button", "cool"],
    ["💲", "Dollar sign", "price cost money"],
    ["#️⃣", "Hashtag", "hash tag number"],
  ],
  arrows: [
    ["⬆️", "Up arrow", "up increase"],
    ["⬇️", "Down arrow", "down decrease"],
    ["⬅️", "Left arrow", "left back"],
    ["➡️", "Right arrow", "right next"],
    ["↗️", "Up-right arrow", "growth increase trend"],
    ["↘️", "Down-right arrow", "decline decrease"],
    ["↙️", "Down-left arrow", "direction"],
    ["↖️", "Up-left arrow", "direction"],
    ["↔️", "Left-right arrow", "both ways swap"],
    ["↕️", "Up-down arrow", "both ways"],
    ["↩️", "Return arrow", "undo back reply"],
    ["↪️", "Forward arrow", "redo forward"],
    ["⤴️", "Curving up", "up"],
    ["⤵️", "Curving down", "down"],
    ["🔃", "Clockwise arrows", "reload refresh"],
    ["🔁", "Repeat", "loop recurring again"],
    ["🔀", "Shuffle", "random mix"],
    ["▶️", "Play", "start go video"],
    ["⏸️", "Pause", "hold wait"],
    ["⏹️", "Stop", "end halt"],
    ["⏭️", "Next track", "skip next"],
    ["⏮️", "Previous track", "back previous"],
    ["⏩", "Fast forward", "speed up faster"],
    ["⏪", "Rewind", "back"],
    ["🔼", "Up button", "up"],
    ["🔽", "Down button", "down"],
    ["🔝", "Top", "top best up"],
    ["🔜", "Soon", "coming soon upcoming"],
    ["🔙", "Back", "return"],
    ["🔛", "On", "on active"],
    ["🔚", "End", "finish"],
    ["🔘", "Radio button", "option select"],
    ["🔲", "Black square button", "checkbox box"],
    ["🔳", "White square button", "checkbox box"],
    ["💠", "Diamond with a dot", "shape"],
    ["🔰", "Beginner", "new start"],
    ["🏳️", "White flag", "surrender flag"],
    ["🏴", "Black flag", "flag"],
    ["🎌", "Crossed flags", "celebration japan"],
  ],
};

const STAMPS: { label: string; color: string; keywords: string }[] = [
  { label: "DONE", color: "#22c55e", keywords: "complete finished shipped" },
  { label: "TO DO", color: "#3b82f6", keywords: "todo task pending" },
  { label: "IN PROGRESS", color: "#f59e0b", keywords: "wip doing started" },
  { label: "URGENT", color: "#ef4444", keywords: "asap important now" },
  { label: "IDEA", color: "#a855f7", keywords: "thought concept brainstorm" },
  { label: "REVIEW", color: "#6366f1", keywords: "check feedback approve" },
  { label: "DRAFT", color: "#94a3b8", keywords: "wip unfinished" },
  { label: "PUBLISHED", color: "#10b981", keywords: "live posted shipped" },
  { label: "SCHEDULED", color: "#06b6d4", keywords: "queued planned booked" },
  { label: "LAUNCH", color: "#ec4899", keywords: "release go live ship" },
  { label: "MEETING", color: "#8b5cf6", keywords: "call sync event" },
  { label: "DEADLINE", color: "#f97316", keywords: "due date cutoff" },
  { label: "BLOCKED", color: "#111827", keywords: "stuck waiting dependency" },
  { label: "WIN", color: "#eab308", keywords: "success victory result" },
  { label: "FOLLOW UP", color: "#6366f1", keywords: "follow-up chase reminder" },
  { label: "APPROVED", color: "#22c55e", keywords: "ok signed off yes" },
  { label: "PAID", color: "#10b981", keywords: "invoice payment settled" },
  { label: "CANCELLED", color: "#ef4444", keywords: "canceled void dropped" },
  { label: "TOP PRIORITY", color: "#f43f5e", keywords: "p1 critical important first" },
  { label: "NICE TO HAVE", color: "#8b5cf6", keywords: "optional later maybe p3" },
];

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);

/** Stable id from the code points, so a saved sticker keeps its identity across catalogue edits. */
const emojiId = (emoji: string) =>
  "emoji-" + Array.from(emoji, (c) => c.codePointAt(0)!.toString(16)).filter((h) => h !== "fe0f").join("-");

const titleCase = (label: string) => label.charAt(0) + label.slice(1).toLowerCase();

export const STICKERS: StickerDef[] = [
  ...STICKER_CATEGORIES.flatMap(({ key }) =>
    EMOJI[key].map(([emoji, name, keywords]) => ({
      id: emojiId(emoji),
      kind: "emoji" as const,
      emoji,
      name,
      keywords: words(keywords),
      category: key,
    })),
  ),
  ...STAMPS.map(({ label, color, keywords }) => ({
    id: "stamp-" + label.toLowerCase().replace(/\s+/g, "-"),
    kind: "stamp" as const,
    stamp: { label, color },
    name: titleCase(label),
    keywords: words(keywords),
    category: "stamps",
  })),
];

export const EMOJI_STICKERS = STICKERS.filter((s) => s.kind === "emoji");
export const STAMP_STICKERS = STICKERS.filter((s) => s.kind === "stamp");

/** The glyph without its emoji-presentation selector (U+FE0F), which pickers and keyboards add or drop. */
const bareGlyph = (emoji: string) => emoji.replace(/️/g, "");

const BY_GLYPH = new Map(EMOJI_STICKERS.map((s) => [bareGlyph(s.emoji ?? ""), s]));

/** A placed emoji's catalogue entry (its name, for screen readers), if it is one of ours. */
export const stickerForEmoji = (emoji: string): StickerDef | undefined => BY_GLYPH.get(bareGlyph(emoji));

/* ------------------------------------------------------------------ sizes and ink */

/** The platform's colour-emoji faces, so a sticker never falls back to a monochrome text glyph. */
export const EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji", sans-serif';

/** Default box of an emoji sticker on the board, in canvas px. */
export const EMOJI_SIZE = 88;
/** Default box of a logo sticker. */
export const LOGO_SIZE = 72;
/** Default height of a stamp; its width follows the label (stampSize). */
export const STAMP_HEIGHT = 56;

/** Stamp geometry as fractions of its height, shared by the node and the size estimate. */
export const STAMP_FONT = 0.4;
export const STAMP_PAD = 0.36;
/** Letter spacing of a stamp label, in em. */
export const STAMP_TRACKING = 0.05;

// Advance widths (em) of Prompt ExtraBold, the heading face at weight 800 that stamps are set in,
// measured from the font file the app ships. Knowing them sizes a stamp's frame to its label before
// anything renders, so a new stamp never has to squash its lettering to fit.
const CAP_EM: Record<string, number> = {
  A: 0.798, B: 0.672, C: 0.676, D: 0.703, E: 0.557, F: 0.547, G: 0.691, H: 0.727, I: 0.287,
  J: 0.398, K: 0.745, L: 0.529, M: 0.838, N: 0.706, O: 0.794, P: 0.647, Q: 0.799, R: 0.657,
  S: 0.574, T: 0.593, U: 0.724, V: 0.798, W: 0.99, X: 0.782, Y: 0.766, Z: 0.611, " ": 0.32,
};

/** Width in px of `label` set as a stamp (upper case, tracked) at `fontSize`. */
export function stampTextWidth(label: string, fontSize: number): number {
  const chars = Array.from(label.toUpperCase());
  const em = chars.reduce((sum, c) => sum + (CAP_EM[c] ?? 0.62), 0) + Math.max(0, chars.length - 1) * STAMP_TRACKING;
  return em * fontSize;
}

/** A stamp's natural frame at height `h`: its label plus padding, and never squarer than 1.6 : 1. */
export function stampSize(label: string, h: number = STAMP_HEIGHT): { w: number; h: number } {
  const w = stampTextWidth(label, h * STAMP_FONT) + 2 * h * STAMP_PAD;
  return { w: Math.ceil(Math.max(w, h * 1.6)), h };
}

/** A new stamp's tilt in degrees (PlannerStickerData.rotation), as a hand-pressed stamp lands. */
export const STAMP_ROTATION = -6;

/** The bounds of a stamp turned by `rotation` degrees: its natural frame's rotated box. */
export function stampBox(label: string, rotation: number = STAMP_ROTATION): { w: number; h: number } {
  const { w, h } = stampSize(label);
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  return { w: w * cos + h * sin, h: w * sin + h * cos };
}

/**
 * The box a new sticker node should be created with (data.w / data.h) — what StickerNode assumes
 * when they are unset. A stamp's box is its frame's bounds at the default tilt, so the ink fills it
 * edge to edge; turning it later (data.rotation) keeps the box and the ink's size.
 */
export function stickerSize(s: { emoji?: string; stamp?: { label: string } }): { w: number; h: number } {
  if (!s.stamp) return { w: EMOJI_SIZE, h: EMOJI_SIZE };
  const box = stampBox(s.stamp.label, STAMP_ROTATION);
  return { w: Math.round(box.w), h: Math.round(box.h) };
}

const toLinear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminanceOf = (rgb: number[]) => 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const mixTo = (rgb: number[], target: number, t: number) => rgb.map((v) => Math.round(v + (target - v) * t));
const toHex = (rgb: number[]) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");

/** The boards' paper: white in the light theme, brand-dark (#062817) in the dark one. */
const PAPER_LIGHT = 1;
const PAPER_DARK = luminanceOf([0x06, 0x28, 0x17]);

/**
 * The ink a stamp of `color` prints in, per theme. The palette colour is the stamp's identity, but
 * a yellow WIN or a green DONE in the raw swatch is under 2:1 on white — so on the light board the
 * ink is deepened until its big bold label clears 3:1 (a real stamp pad's ink is darker than the
 * swatch anyway), and on the dark board it is lifted towards white until it clears 4.5:1, which
 * also turns a near-black BLOCKED into light grey instead of letting it vanish.
 */
export function stampInk(color: string): { light: string; dark: string } {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return { light: color, dark: color };
  const hex = m[1].length === 3 ? Array.from(m[1], (c) => c + c).join("") : m[1];
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lum = luminanceOf(rgb);

  let light = rgb;
  for (let t = 0.05; t <= 0.7 && contrast(luminanceOf(light), PAPER_LIGHT) < 3; t += 0.05) light = mixTo(rgb, 0, t);

  // A floor of lift even for bright colours, so dark-theme ink reads as light ink rather than neon.
  let lift = lum < 0.08 ? 0.82 : lum < 0.3 ? 0.35 : 0.15;
  let dark = mixTo(rgb, 255, lift);
  while (lift < 1 && contrast(luminanceOf(dark), PAPER_DARK) < 4.5) {
    lift = Math.min(1, lift + 0.05);
    dark = mixTo(rgb, 255, lift);
  }
  return { light: toHex(light), dark: toHex(dark) };
}

/* ------------------------------------------------------------------ search */

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "");

/**
 * How well `query` matches an item, or 0 when it does not. Every query word has to hit the name,
 * a keyword or the glyph itself; whole-name and word-start hits rank above keyword and substring
 * hits, so "star" puts Star before Glowing star before Star-struck before Sparkles.
 */
export function searchScore(query: string, name: string, keywords: readonly string[], glyph?: string): number {
  const q = fold(query.trim());
  if (!q) return 0;
  if (glyph && query.trim() === glyph) return 200;
  const n = fold(name);
  if (n === q) return 120;
  const nameWords = n.split(/[\s\-/&()]+/).filter(Boolean);
  const keys = keywords.map(fold);
  let score = n.startsWith(q) ? 60 : 0;
  for (const term of q.split(/\s+/)) {
    let best = 0;
    for (const w of nameWords) {
      if (w === term) best = Math.max(best, 30);
      else if (w.startsWith(term)) best = Math.max(best, 22);
    }
    for (const k of keys) {
      if (k === term) best = Math.max(best, 18);
      else if (k.startsWith(term)) best = Math.max(best, 12);
    }
    if (!best && term.length >= 3 && (n.includes(term) || keys.some((k) => k.includes(term)))) best = 5;
    if (!best) return 0;
    score += best;
  }
  return score;
}

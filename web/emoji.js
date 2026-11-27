/**
 * The emoji parents pick task icons from, by the jobs families give kids.
 * Each entry is [emoji, search words]. Emoji stay at Unicode 13 or older so
 * Noto Color Emoji on the Pi and older phones draw them all.
 */
export const EMOJI_GROUPS = [
  { key: 'morning', short: 'Morning', label: 'Morning and bedtime', items: [
    ['⏰', 'alarm clock wake up'], ['🌅', 'sunrise morning'], ['☀️', 'sun morning day'], ['🛏️', 'bed make your bed'],
    ['👕', 't-shirt get dressed clothes'], ['👖', 'jeans pants trousers dressed'], ['🧦', 'socks dressed'], ['👟', 'shoes sneakers'],
    ['🧥', 'coat jacket'], ['🧢', 'cap hat'], ['🎒', 'backpack school bag pack'], ['🌙', 'moon night bedtime'],
    ['😴', 'sleep tired bedtime'], ['💤', 'zzz sleep nap'], ['🧸', 'teddy bear bedtime toy'], ['🩲', 'underwear pyjamas'],
    ['👗', 'dress clothes'], ['🧤', 'gloves mittens winter'],
  ] },
  { key: 'hygiene', short: 'Hygiene', label: 'Hygiene', items: [
    ['🦷', 'teeth tooth brush'], ['🪥', 'toothbrush brush teeth'], ['🚿', 'shower wash'], ['🛁', 'bath tub wash'],
    ['🧼', 'soap wash hands'], ['🧴', 'lotion sunscreen cream'], ['🧻', 'paper toilet roll'], ['🚽', 'toilet potty'],
    ['💇', 'haircut hair brush comb'], ['💅', 'nails nail polish'], ['✂️', 'scissors cut nails'], ['🤧', 'tissue sneeze nose blow'],
    ['🩹', 'bandage plaster first aid'], ['💊', 'medicine pill vitamin'], ['👓', 'glasses'], ['🧽', 'sponge scrub wash'],
  ] },
  { key: 'chores', short: 'Chores', label: 'Chores', items: [
    ['🧹', 'broom sweep tidy clean'], ['🧺', 'laundry basket washing'], ['🗑️', 'trash bin garbage rubbish'], ['♻️', 'recycling recycle'],
    ['🪣', 'bucket mop clean'], ['🪟', 'window wash clean'], ['🚪', 'door'], ['🛋️', 'couch sofa tidy living room'],
    ['📦', 'box packing put away'], ['🔧', 'wrench fix repair'], ['🔨', 'hammer fix build'], ['🪛', 'screwdriver fix'],
    ['🚗', 'car wash'], ['🧷', 'safety pin mend sew'], ['🪜', 'ladder'], ['💡', 'light bulb lights off'],
    ['🧯', 'fire extinguisher safety'], ['🪠', 'plunger toilet clean'],
  ] },
  { key: 'kitchen', short: 'Kitchen', label: 'Kitchen', items: [
    ['🍽️', 'plate dinner table set clear dishes'], ['🍴', 'fork knife cutlery'], ['🥄', 'spoon'], ['🥣', 'bowl breakfast cereal'],
    ['🍳', 'cooking egg frying pan'], ['🥪', 'sandwich lunch'], ['🥗', 'salad vegetables'], ['🍎', 'apple fruit snack'],
    ['🍌', 'banana fruit'], ['🥕', 'carrot vegetables'], ['🥦', 'broccoli vegetables'], ['🥛', 'milk glass drink'],
    ['🧃', 'juice box drink'], ['💧', 'water drink'], ['🥞', 'pancakes breakfast'], ['🍝', 'pasta spaghetti dinner'],
    ['🍕', 'pizza dinner'], ['🧁', 'cupcake bake baking'], ['🍪', 'cookie bake baking'], ['🫖', 'teapot tea'],
  ] },
  { key: 'pets', short: 'Pets', label: 'Pets', items: [
    ['🐶', 'dog puppy walk feed'], ['🐱', 'cat kitten feed'], ['🐟', 'fish feed'], ['🐠', 'tropical fish tank aquarium'],
    ['🐹', 'hamster'], ['🐰', 'rabbit bunny'], ['🐦', 'bird'], ['🐢', 'turtle tortoise'],
    ['🦎', 'lizard gecko'], ['🐍', 'snake'], ['🐴', 'horse pony'], ['🐔', 'chicken hen eggs'],
    ['🦴', 'bone dog treat'], ['🐾', 'paw prints pet'], ['🦮', 'guide dog walk lead leash'], ['🐕', 'walk dog'],
    ['🐈', 'litter cat'], ['🐭', 'mouse'],
  ] },
  { key: 'school', short: 'School', label: 'School and homework', items: [
    ['📚', 'books reading homework'], ['📖', 'open book read reading'], ['✏️', 'pencil homework write'], ['🖍️', 'crayon drawing colouring'],
    ['📝', 'memo notes writing'], ['📐', 'triangle ruler maths geometry'], ['📏', 'ruler measure'], ['🧮', 'abacus maths counting'],
    ['🔢', 'numbers maths'], ['🔤', 'letters spelling abc'], ['🔬', 'microscope science'], ['🧪', 'test tube science experiment'],
    ['🌍', 'globe world geography'], ['🗺️', 'map geography'], ['💻', 'laptop computer coding'], ['🎓', 'graduation cap school'],
    ['🏫', 'school building'], ['📓', 'notebook'], ['🖇️', 'paperclips'], ['📅', 'calendar planner'],
  ] },
  { key: 'outdoors', short: 'Outdoors', label: 'Outdoors and garden', items: [
    ['🌱', 'seedling plant grow'], ['🪴', 'potted plant water plants'], ['🌻', 'sunflower garden'], ['🌷', 'tulip flowers'],
    ['🌳', 'tree park'], ['🍂', 'leaves autumn fall rake'], ['🍁', 'maple leaf autumn'], ['❄️', 'snow snowflake shovel winter'],
    ['☃️', 'snowman winter'], ['🌧️', 'rain'], ['🚲', 'bike bicycle ride'], ['🛴', 'scooter ride'],
    ['🌿', 'herb leaves weeding'], ['🐛', 'bug caterpillar'], ['🐝', 'bee'], ['🦋', 'butterfly'],
    ['⛺', 'tent camping'], ['🥾', 'hiking boot walk'], ['🏖️', 'beach'], ['🌈', 'rainbow'],
  ] },
  { key: 'sports', short: 'Sports', label: 'Sports and music', items: [
    ['⚽', 'soccer football ball'], ['🏀', 'basketball ball'], ['🏈', 'american football'], ['⚾', 'baseball'],
    ['🎾', 'tennis'], ['🏐', 'volleyball'], ['🏓', 'ping pong table tennis'], ['🏒', 'hockey'],
    ['🏊', 'swimming swim'], ['🤸', 'gymnastics cartwheel'], ['🛹', 'skateboard'], ['⛸️', 'ice skate skating'],
    ['🥋', 'martial arts karate judo'], ['🩰', 'ballet dance'], ['🏃', 'running run exercise'], ['🎹', 'piano keyboard music practice'],
    ['🎸', 'guitar music'], ['🎻', 'violin music'], ['🥁', 'drum music'], ['🎺', 'trumpet music'],
    ['🎷', 'saxophone music'], ['🎤', 'microphone singing'], ['🎵', 'music note song'], ['🎨', 'art painting palette'],
  ] },
  { key: 'money', short: 'Money', label: 'Money and shopping', items: [
    ['💰', 'money bag savings'], ['💵', 'cash dollar money'], ['🪙', 'coin money'], ['🐷', 'piggy bank savings pig'],
    ['🏦', 'bank'], ['🛒', 'shopping cart groceries'], ['🛍️', 'bags shopping'], ['🧾', 'receipt'],
    ['💳', 'card pay'], ['🎁', 'gift present'], ['🏷️', 'price tag label'], ['📈', 'chart grow savings'],
  ] },
  { key: 'screens', short: 'Screens', label: 'Screen time', items: [
    ['📺', 'tv television watch'], ['🎮', 'video game controller console'], ['📱', 'phone mobile'], ['🖥️', 'computer desktop'],
    ['🎧', 'headphones listen'], ['🕹️', 'joystick game arcade'], ['🎬', 'movie film'], ['📷', 'camera photo'],
    ['⏱️', 'stopwatch timer'], ['⏳', 'hourglass time limit'], ['📵', 'no phones off screens'], ['🔌', 'plug charge'],
    ['🔋', 'battery charge'], ['🍿', 'popcorn movie night'], ['📻', 'radio'], ['🧩', 'puzzle jigsaw'],
  ] },
  { key: 'treats', short: 'Treats', label: 'Treats and outings', items: [
    ['🍦', 'cone ice cream treat'], ['🍨', 'sundae ice cream dessert'], ['🍩', 'donut doughnut treat'], ['🍰', 'shortcake cake slice dessert'],
    ['🍫', 'chocolate bar treat'], ['🍬', 'candy sweets'], ['🍭', 'lollipop candy sweets'], ['🍡', 'sweets dango'],
    ['🎂', 'cake birthday'], ['🍓', 'strawberry fruit'], ['🍔', 'burger hamburger'], ['🍟', 'fries chips'],
    ['🌭', 'hot dog'], ['🌮', 'taco'], ['🥤', 'drink soda cup'], ['🧋', 'bubble tea drink'],
    ['🎈', 'balloon party'], ['🎟️', 'ticket admission'], ['🎪', 'circus show'], ['🎡', 'ferris wheel fair'],
    ['🎢', 'roller coaster theme park'], ['🎠', 'carousel merry go round'], ['🎳', 'bowling'], ['🧗', 'climbing wall'],
    ['🎯', 'darts target game'], ['🦁', 'zoo lion'], ['🪁', 'kite fly'], ['🪀', 'yo-yo toy'],
    ['🏰', 'castle trip'], ['🏞️', 'park nature outing'], ['🏕️', 'camping'], ['🦉', 'owl stay up late night'],
  ] },
  { key: 'kindness', short: 'Kindness', label: 'Kindness', items: [
    ['❤️', 'heart love'], ['💛', 'yellow heart'], ['💚', 'green heart'], ['💙', 'blue heart'],
    ['💜', 'purple heart'], ['🤗', 'hug'], ['🤝', 'handshake help share'], ['👋', 'wave hello'],
    ['😊', 'smile happy'], ['🙏', 'please thank you thanks'], ['⭐', 'star'], ['🌟', 'glowing star shine'],
    ['✨', 'sparkles'], ['💌', 'letter love note card'], ['🎉', 'party celebrate'], ['👍', 'thumbs up good job'],
    ['🏆', 'trophy win'], ['🥇', 'medal first'], ['💐', 'flowers bouquet'], ['☎️', 'call phone grandparents'],
  ] },
];

/** The row's emoji before a family has used any. */
export const QUICK = ['⭐', '🛏️', '🦷', '👕', '🎒', '🥣', '📚', '🧹', '🍽️', '🐶', '🎹', '🚿'];

/** The reward form's row before a family has rewards with icons. */
export const REWARD_QUICK = ['🎁', '📱', '🎬', '🍦', '🎮', '🍕', '🎟️', '🧗', '💵', '🎨', '🌙'];

/** Every emoji with its words, once, in group order. */
export const ALL_EMOJI = (() => {
  const seen = new Map();
  for (const group of EMOJI_GROUPS) for (const [emoji, words] of group.items) if (!seen.has(emoji)) seen.set(emoji, words);
  return [...seen].map(([emoji, words]) => ({ emoji, words }));
})();

/** An emoji's first word, for its accessible name: "🦷" → "teeth". */
export const emojiName = (emoji) => ALL_EMOJI.find((e) => e.emoji === emoji)?.words.split(' ')[0] ?? emoji;

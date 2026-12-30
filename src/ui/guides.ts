/** Step-by-step help, behind the "i" next to what needs more than one press. */
export interface Guide {
  title: string;
  steps: readonly string[];
  tip?: string;
}

const guide = (title: string, steps: readonly string[], tip?: string): Guide => ({
  title,
  steps,
  ...(tip ? { tip } : {}),
});

export const GUIDES = {
  capture: guide(
    'Capture the empty room',
    [
      'In Meet, turn on your camera with “Cloak Camera” chosen. Leave the laptop and the lights as they will be in the call.',
      'Press Capture room, or Alt+C.',
      'Step out of the picture before the countdown ends. Nobody else may be in it.',
      'Stay out until Meet’s page says “Room captured and saved”.',
      'Sit down again and press Vanish.',
    ],
    'Moved the laptop, or is the light different? Do it again. The photo stays on this computer.',
  ),
  learn: guide(
    'Vanish without a room photo',
    [
      'Leave “Learn the room while you move” on.',
      'Lean or walk to one side for a few seconds, then to the other, so that the camera sees what is behind you.',
      'Watch “Room known” at the top. Near 100 % you can vanish cleanly.',
    ],
    'What you never uncover is painted by an AI if its switch is on. A room photo always looks better.',
  ),
  cloth: guide(
    'Magic cloth',
    [
      'Take a cloth in one strong colour that nothing else in view has, such as bright green.',
      'Capture the room first.',
      'Press Magic cloth, then Scan my cloth.',
      'Keep the cloth out of view for the first 2 seconds.',
      'When the countdown asks for it, hold it flat so that it fills the middle of the picture.',
      'Now whatever it covers disappears.',
    ],
    'Cloth still showing? Raise Colour range. Other things vanish too? Lower it.',
  ),
  voice: guide(
    'Voice commands',
    [
      'Is there a button “Download language pack”? Press it once and wait until it says “Listening”.',
      'Hold Alt+V, wait for “Listening…” on the Cloak bar, say “vanish”, and let go. With Cloak Mic chosen, others hear nothing.',
      'Say “return” to come back. To end one thing only, say its name first: “ghost return”, “robot voice return”.',
      'Want no key? Set When to listen to “Always, after Hey Cloak” and say “Hey Cloak, vanish” in one go.',
      'Open “What to say” for all the names.',
    ],
    'Not understood? The words that Cloak heard appear on the Meet page. Speak a little slower and nearer the microphone.',
  ),
  signs: guide(
    'Hand signs',
    [
      'Hold one hand up, open to the camera, with all fingers in the picture.',
      'Make the sign, such as ✌, and hold it for about a second.',
      'Lower your hand before you make a sign again.',
      'Open “What each sign does” to give a sign another job.',
    ],
    'Good light on your hand helps the most.',
  ),
  snap: guide(
    'Finger snap',
    [
      'Switch it on and allow the microphone in Meet.',
      'Snap near the microphone: you turn to dust. Snap again to come back.',
      'Missed snaps, or wrong noises? Mute yourself in Meet, then press Start under “Teach Cloak your snap”.',
      'Snap five times, once a second. Then type, talk and click your tongue for 20 seconds, without snapping.',
    ],
    'Cloak keeps numbers about your snap, never its sound.',
  ),
  face: guide(
    'Set up my face',
    [
      'Sit as you do in a call, with light on your face.',
      'Press Set up my face and look at the Meet page.',
      'Do what it says: relax, open your mouth, raise your eyebrows, smile, close your eyes.',
      'Then switch on “My face starts effects” and choose what each expression does.',
    ],
    'Do it again if the light changes or expressions start by themselves.',
  ),
  camera: guide(
    'Choose Cloak in Meet',
    [
      'Open or refresh your Meet tab.',
      'In Meet, press ⋮ and then Settings.',
      'Under Video, choose “Cloak Camera”.',
      'Under Audio, choose “Cloak Mic” as the microphone.',
      'Turn off Meet’s own background and lighting effects.',
      'If you have more than one camera or microphone, choose the real ones here.',
    ],
    'To stop using Cloak, choose your normal camera and microphone in Meet again.',
  ),
  changer: guide(
    'Change your voice',
    [
      'In Meet, open Settings › Audio and choose “Cloak Mic”.',
      'Open “Hear yourself first”, choose a voice, press Hear yourself and speak for 4 seconds. Only you hear the result.',
      'Press the voice above to use it in the call.',
      'Press “My own voice” to end it.',
    ],
    'You do not hear the change yourself while you talk. That is normal.',
  ),
  board: guide(
    'Play sounds in the call',
    [
      'In Meet, choose “Cloak Mic” and unmute yourself.',
      'In Meet’s audio settings, turn off noise cancellation, or it removes the sounds.',
      'Press a sound. Everyone hears it.',
      'For your own, use Add my own sound and choose an MP3 or WAV file. Its first 6 seconds are used.',
    ],
    'Say “sound” and its name to play one by voice.',
  ),
  memes: guide(
    'Memes',
    [
      'Make your first one: open Add a meme, type a phrase, choose an emoji or a picture, press Add meme.',
      'Switch on Meme Mode and turn on Cloak Camera in Meet.',
      'Wait until it says “Listening”. The first time, download the language pack.',
      'Say one of your phrases. It pops up for everyone.',
      'Is a phrase missed? Choose it under Try it, press Record a word and say it once.',
    ],
    'Only use pictures of people who are fine with it.',
  ),
  scene: guide(
    'Save your own scene',
    [
      'Switch on what you want together: a background, weather, effects, a mode.',
      'Type a name at the bottom of the scenes and press Save.',
      'Say “scene” and that name, or press it, to get all of it back.',
    ],
    'Edit lets you delete scenes. Cloak’s own can be brought back.',
  ),
  move: guide(
    'Export and import',
    [
      'Press Export settings. A file is saved to your Downloads.',
      'For another person, switch on “It is for somebody else” first. Your name, your phrases and the measurements of your face are then left out.',
      'On the other computer, open this page and choose the file under Import settings.',
    ],
    'Room photos, pictures, sounds and avatars are never in the file.',
  ),
  avatar: guide(
    'Avatar',
    [
      'Capture the room first, so that nothing of you shows around it.',
      'Press Avatar and pick one from the pictures that open below.',
      'Look at the camera. It copies your head, eyes and mouth.',
      'Hold a hand up in view and it waves too.',
      'For your own, choose a .vrm file below.',
    ],
    'It does not fit your face? Run Set up my face in the Control tab.',
  ),
  fire: guide('Fire breath', [
    'Press Fire breath.',
    'Look at the camera and open your mouth wide.',
    'Close it to stop the fire. Press Fire breath again to end the effect.',
  ]),
  sparkles: guide('Smile sparkles', [
    'Press Smile sparkles.',
    'Smile widely. The sparkles stay as long as the smile.',
  ]),
  image: guide(
    'Your own background',
    [
      'Choose a picture or video from your computer below.',
      'Press My picture or video to put it behind you.',
    ],
    'The file stays on this computer.',
  ),
  portal: guide('Walk through the portal', [
    'Capture the room first.',
    'Press Portal. It opens behind you.',
    'Say “step through” to walk in and out of sight. Say it again to come back.',
  ]),
  remix: guide(
    'Pixel Remix',
    [
      'Capture the room first. Without it only your head changes.',
      'Press Pixel Remix, then choose a picture below. Your pixels fly into it.',
      'For your own picture, click Add a picture, or drop or paste one there.',
      'Move the box so that it is filled by the face. A close-up is easiest to recognise.',
      'Type a name and press Add to gallery. Then you can say “remix” and that name.',
    ],
    'Sit fairly close, with light on you. The pictures you add stay on this computer.',
  ),
  draw: guide(
    'Write in the air',
    [
      'Press Air drawing and hold up one hand.',
      'Point with your index finger to write.',
      'Curl the finger to stop, move on, and point again.',
      'Wrong line? Say “undo”. To wipe all of it, show your open palm or press Clear.',
    ],
    'You see it as in a mirror. Pause for two seconds and Cloak turns it round, so that others can read it.',
  ),
  strings: guide(
    'Air Strings',
    [
      'In Meet, choose “Cloak Mic” and unmute. In Meet’s audio settings, turn noise cancellation off, or it removes the music.',
      'Press Air Strings and show both hands. Each hand that Cloak sees gets a small ring.',
      'Pinch thumb and index finger of both hands. The rings turn small and bright.',
      'Pull your hands apart, then open them. A string hangs there. Short strings sound high, long ones low.',
      'Move your index finger all the way through a string to play it, or pick it with thumb and finger. Faster is louder.',
      'To tune a string, pinch one of its ends and keep still until the ring turns bright. Then drag. To move the whole string, take one end in each hand.',
      'Hold your fist on a string to silence it. Keep it there for a second and the string is deleted.',
      'Dragging a string out of the picture deletes it too. “Undo” brings it back, and “clear strings” deletes all.',
    ],
    'Wear headphones if you can. Your other hand signs pause while you play. The sound comes a moment after your finger. Sit back, so that both hands are in the picture.',
  ),
  charge: guide('Power fist', [
    'Press Power fist.',
    'Make a fist in view of the camera and hold it. The glow grows.',
    'Open your hand to let go.',
  ]),
  energy: guide('Energy ball', [
    'Press Energy ball.',
    'Hold both hands close together in front of you, palms facing each other.',
    'Wait until it glows.',
    'Push both hands towards the camera to throw it.',
  ]),
  raise: guide('Raised hand', [
    'Press Raised hand.',
    'Lift your hand above your shoulder, in view of the camera.',
    'Under its settings you can let Cloak press Meet’s own raise-hand button too.',
  ]),
  nametag: guide('Name tag', [
    'Type your name below, and a second line if you like.',
    'Press Name tag. Everyone in the call can read it.',
  ]),
  captions: guide(
    'Captions of what you say',
    [
      'In Meet, choose “Cloak Mic”, so that Cloak knows when you are muted.',
      'Press Captions. The first time, Chrome downloads a language pack.',
      'Unmute and speak. Your words appear on your video.',
      'Choose the style, and a language to translate into if your Chrome can, in the settings below.',
    ],
    'They stop while you are muted. Only your own words are shown.',
  ),
} satisfies Record<string, Guide>;
export type GuideName = keyof typeof GUIDES;

/** The effects and modes that take more than one press. Most have a guide of the same name. */
const OTHER: Record<string, GuideName> = { chroma: 'cloth', remixhead: 'remix' };
const EFFECTS_WITH_ONE = new Set<string>([
  'avatar',
  'fire',
  'sparkles',
  'image',
  'portal',
  'remix',
  'draw',
  'strings',
  'charge',
  'energy',
  'raise',
  'nametag',
  'captions',
] satisfies GuideName[]);
export const guideFor = (id: string): GuideName | null =>
  OTHER[id] ?? (EFFECTS_WITH_ONE.has(id) ? (id as GuideName) : null);

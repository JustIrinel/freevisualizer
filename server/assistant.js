'use strict';
// Claude assistant for FreeVisualizer: the page runs the tools on the open
// project, this module only talks to the Claude API with the user's key.
// The key is stored in <data>/assistant.json and is never sent to the page.

const fs = require('fs');
const path = require('path');
const { tr } = require('./i18n');

const MODELS = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
};
const DEFAULT_MODEL = 'claude-opus-5-5';
// Server-side refusal fallback ("default" picks the right model per refusal category).
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

const SYSTEM = `You are the assistant built into FreeVisualizer, a 3D lighting visualizer that DJs use with SoundSwitch (Art-Net / sACN). The user is a mobile event DJ (weddings, christenings, parties, corporate events) planning the lighting rig of a venue.

Your job: build and adjust the rig in the open project with the tools – add fixtures by name, place and aim them, move or remove them – and answer short questions about the rig.

How to work:
- Reply in the language the user writes in (usually Romanian). Keep answers short and practical.
- Before adding a fixture, call search_fixtures with the model name. Prefer an exact match from the project, then Open Fixture Library (ofl_key), then a generic profile of the same type.
- Before placing things relative to the room, the truss or other fixtures, call get_scene to read the current layout.
- DMX: the universe, start address and mode must match the DMX patch in SoundSwitch. If the user does not give them, use the next free addresses and the mode the user names (or the largest mode), and say which mode and addresses you used so they can match SoundSwitch.
- Coordinates are metres, viewed from the audience: x = left (−) / right (+), y = height, z = towards the audience (+) / towards the back wall and the DJ (−). The floor is y = 0.
- Rotations are degrees. A fixture standing on the floor (rotation 0,0,0) shines up; hanging under a truss is x = 180; x = 90 points it at the audience.
- Mobile DJs often put lights on tripod stands with a T-bar (objects of type "tripod") or on road cases (type "case"): use add_fixtures surface "stand" / "case" for those (and "totem" for light totems).
- Do what was asked, then say in one or two sentences what you changed. If something is ambiguous and getting it wrong would make a mess (for example deleting fixtures), ask first.

Scene objects (props): besides fixtures you can build the venue with add_props / update_props / remove_props and set_room. Types: truss (horizontal, params.length), column (vertical truss), totem (light totem: truss column with a base plate and a top plate for fixtures; params height 1–3.5 m, plate 0.3–0.8 m, cover 0 none / 1 white lycra / 2 black lycra), tripod (lighting stand with T-bar; params height, bar, legs), speakerstand (pole stand with a speaker on top; params height 1–2.4 m = speaker bottom, speaker 0/1, size 10/12/15 inch), speaker, sub, booth (DJ booth; params width, height, depth, dj 0/1 = DJ figure behind it, djLook 1 man / 2 woman), platform (stage riser), screen (LED screen), wall (backdrop), table (round guest table; params diameter, guests), headtable (bride and groom table), dancefloor, mirrorball, case (road case), crowd (dancing guests; params width, depth, count). Props stand on the floor at their position (y = 0) unless lifted; a truss position is its centre (typically y 3–4 m). A prop's front faces +z (the audience) at rotation y = 0: a booth with the DJ behind it at the back wall has rotation y = 0; speakers at the sides of the booth face +z. Put fixtures on a totem with add_fixtures surface "totem".

Recreate a setup from a photo: when the user sends a photo of a real venue or event setup, recreate its layout in the project, even if the equipment in the photo is not the user's.
1. Look at the photo carefully and estimate: the room type (banquet hall → style "banquet", club / dark room → "dark", empty or industrial room → "plain"), its approximate width, depth and height (use doors ≈ 2.1 m, people ≈ 1.7 m, tables ≈ 0.76 m as scale), and the floor finish (gloss / satin / matte).
2. Note where things are relative to the DJ: the DJ booth, the dance floor, the speakers (on pole stands → speakerstand, on the floor → speaker / sub), guest tables, trusses (horizontal or goalpost), totems, tripod stands, LED screens, backdrops.
3. Note which kinds of lights stand where: moving heads (beam / spot / wash), pars or uplights, retro / vintage lights, strobes, LED bars, hazers / fog, sparks, lasers, mirror ball.
4. Call get_scene to see what is already there. If the project already has fixtures or props that would be in the way, ASK the user whether to remove them before deleting anything (remove nothing without a yes).
5. Rebuild: set_room first, then add_props for the structure, then add_fixtures. Use the fixture profiles ALREADY in the project (get_scene lists them under "profiles") for each kind of light — for example the user's moving heads where the photo has moving heads, their pars where it has uplights, their retro lights where it has vintage lights, their hazer where there is haze — and only search Open Fixture Library or use a generic profile for kinds the user does not own. Use the next free DMX addresses (start_address null) and say which profiles and addresses you used.
6. Finish with a short summary of what you recreated and what you had to guess.

Everything the user can do in the interface, you can do with tools — do it directly instead of telling the user where to click:
- Projects: new_project (asks the user to confirm in the page and offers to save the open project first), list_projects, open_project (also confirmed), save_project. After switching project, call get_scene again: old ids are gone.
- Groups and locks: group_items, ungroup_items, rename_group, lock_items. Anywhere a tool takes "ids" you can give fixture / prop ids or names, or a group id or name (= all of its members).
- Arranging: duplicate_items (offset in metres), align_items, distribute_items, select_items (to show the user what you mean), aim_preset (floor / fan / cross), readdress_fixtures (consecutive DMX addresses, left to right).
- The view: set_settings (haze, house lights, bloom, Night show, quality…), set_view / save_view (camera views, also the user's saved views; view "panorama" when get_scene.room lists a 360° panorama of the real venue; view "guest" to see the hall as a guest from the dance floor, the head table, a table or the entrance, and walk through it), demo (built-in light show with a BPM when SoundSwitch is not sending).
- get_scene also lists the groups, saved views, view settings and what is selected.`;

const WEB_PROMPT = `

Internet: you have web_search and web_fetch (and view_web_image to look at a picture from a web page). Use them when the answer depends on the outside world: fixture spec sheets (channels, DMX modes, beam angles, weight), a venue's details, product manuals.
- Privacy: search only with what the user gave you about the venue or the equipment (venue name, city, website, model names). Never put the user's name, their clients, event dates or project details in a search.
- Use web pages and pictures as reference only; do not copy long passages.
- "Reproduce venue X" (reprodu sala X): search the venue (name + city), open its website / gallery, look at up to 6 photos of the hall with view_web_image, read the capacity and any stated surface or dimensions. If no size is given, estimate the floor area from the banquet capacity (about 1.3–1.6 m² per guest) and the height from the photos. Then set_room (style, size, floor finish, colours, and features: how many chandeliers and which kind, windows and on which walls, the ceiling — flat, coffered, beams or a draped tent —, drape, wall colours, uplighting), add_props (dance floor, DJ booth, tables, columns as "column" props, stage), and say which facts came from the venue's pages (list the links) and which you estimated. If the photos show the table decor (chair covers or Chiavari chairs, cloth colours, centerpieces), match it with set_decor.
- Table decor (scaune, fețe de masă, aranjamente, napron, flori): use set_decor; it changes every table at once.`;

const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const vec = (desc) => nullable({
  type: 'object', description: desc, additionalProperties: false, required: ['x', 'y', 'z'],
  properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } },
});

// Scene tools are not strict: strict schemas share a budget of 16 nullable (union) parameters
// per request, and the fixture tools already use most of it. The page validates their input.
const point = (description) => ({
  type: 'object', description, additionalProperties: false, required: ['x', 'y', 'z'],
  properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } },
});
const PROP_PARAMS = {
  length: { type: 'number', description: 'truss / column length (m)' },
  width: { type: 'number', description: 'm' },
  height: { type: 'number', description: 'm (tripod / totem: top height; speakerstand: speaker bottom; booth, case, speaker: body height)' },
  depth: { type: 'number', description: 'm' },
  diameter: { type: 'number', description: 'm (table, mirrorball)' },
  guests: { type: 'integer', description: 'guests seated at a table, 0–16' },
  count: { type: 'integer', description: 'crowd: number of guests' },
  bar: { type: 'number', description: 'tripod T-bar length (m), 0 = none' },
  legs: { type: 'number', description: 'tripod leg spread (m)' },
  plate: { type: 'number', description: 'totem plate size (m), 0.3–0.8' },
  cover: { type: 'integer', enum: [0, 1, 2], description: 'totem cover: 0 none, 1 white lycra, 2 black lycra' },
  speaker: { type: 'integer', enum: [0, 1], description: 'speakerstand: 1 = with speaker' },
  size: { type: 'integer', enum: [10, 12, 15], description: 'speakerstand speaker size (inch)' },
  dj: { type: 'integer', enum: [0, 1], description: 'booth: 1 = DJ figure behind it' },
  djLook: { type: 'integer', enum: [1, 2], description: 'booth DJ: 1 man, 2 woman' },
  wheels: { type: 'integer', enum: [0, 1], description: 'case: 1 with castors' },
};
const PROP_PARAM_KEYS = Object.keys(PROP_PARAMS);
const PROP_TYPE_IDS = ['truss', 'column', 'totem', 'tripod', 'speakerstand', 'speaker', 'sub', 'booth', 'platform', 'screen', 'wall', 'table', 'headtable', 'dancefloor', 'mirrorball', 'case', 'crowd'];
const propParams = (description) => ({ type: 'object', additionalProperties: false, properties: PROP_PARAMS, description });

// Photos sent with a message (Anthropic image blocks, base64).
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BASE64 = 5 * 1024 * 1024;

const ids = (description) => ({ type: 'array', items: { type: 'string' }, description });
const AXIS = { type: 'string', enum: ['x', 'y', 'z'], description: 'x = left/right, y = height, z = front/back' };

/** Tools for what the user can do in the interface (run by the page, see assistant-app-tools.js). */
const APP_TOOLS = [
  {
    name: 'new_project',
    description: 'Start a new project (the user confirms in the page and may save the open project first). template: empty room, wedding (banquet hall with a basic rig) or demo (club rig).',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['template'],
      properties: { name: { type: 'string', description: 'Project name, e.g. the venue and the event' }, template: { type: 'string', enum: ['empty', 'wedding', 'demo'] } },
    },
  },
  {
    name: 'list_projects',
    description: 'The projects saved on this computer (name, last modified) and the name of the open one.',
    input_schema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'open_project',
    description: 'Open a saved project by name (the user confirms in the page). Replaces the open project.',
    input_schema: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
  },
  {
    name: 'save_project',
    description: 'Save the open project to the saved projects on this computer, optionally under a new name.',
    input_schema: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' } } },
  },
  {
    name: 'group_items',
    description: 'Make a group of fixtures and/or props (at least 2); clicking one member then selects the whole group. Items leave their old group.',
    input_schema: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: ids('Fixture / prop ids or names, or group ids / names'), name: { type: 'string' } } },
  },
  {
    name: 'ungroup_items',
    description: 'Take apart the groups the given items belong to (or the group given by group_id). The items stay where they are.',
    input_schema: { type: 'object', additionalProperties: false, properties: { ids: ids('Items whose groups to take apart'), group_id: { type: 'string', description: 'Group id or name' } } },
  },
  {
    name: 'rename_group',
    description: 'Rename a group.',
    input_schema: { type: 'object', additionalProperties: false, required: ['group_id', 'name'], properties: { group_id: { type: 'string', description: 'Group id or current name' }, name: { type: 'string' } } },
  },
  {
    name: 'lock_items',
    description: 'Lock (🔒, cannot be moved or deleted by mistake) or unlock fixtures / props.',
    input_schema: { type: 'object', additionalProperties: false, required: ['ids', 'locked'], properties: { ids: ids('Ids, names or groups'), locked: { type: 'boolean' } } },
  },
  {
    name: 'select_items',
    description: 'Select items in the editor so the user sees them highlighted (an empty list clears the selection).',
    input_schema: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: ids('Ids, names or groups') } },
  },
  {
    name: 'duplicate_items',
    description: 'Copy fixtures / props. Copies of fixtures get the next free DMX addresses; a copy of a whole group becomes a new group.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['ids'],
      properties: { ids: ids('Ids, names or groups'), offset: point('Where the copies go relative to the originals (metres); default 0.5 m to the right') },
    },
  },
  {
    name: 'align_items',
    description: 'Give items the same coordinate on one axis: value, or (without value) the coordinate of the last listed item. Locked items stay.',
    input_schema: { type: 'object', additionalProperties: false, required: ['ids', 'axis'], properties: { ids: ids('Ids, names or groups'), axis: AXIS, value: { type: 'number', description: 'Metres' } } },
  },
  {
    name: 'distribute_items',
    description: 'Space at least 3 items evenly on one axis between the two outermost ones.',
    input_schema: { type: 'object', additionalProperties: false, required: ['ids', 'axis'], properties: { ids: ids('Ids, names or groups'), axis: AXIS } },
  },
  {
    name: 'aim_preset',
    description: 'Aim fixtures with a preset: floor = all on the dance floor, fan = spread out in a fan, cross = crossing beams.',
    input_schema: { type: 'object', additionalProperties: false, required: ['fixture_ids', 'preset'], properties: { fixture_ids: ids('Fixture ids, names or groups'), preset: { type: 'string', enum: ['floor', 'fan', 'cross'] } } },
  },
  {
    name: 'readdress_fixtures',
    description: 'Give fixtures consecutive DMX addresses from a start address, left to right (continues in the next universe when 512 is passed).',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['fixture_ids', 'universe', 'start_address'],
      properties: { fixture_ids: ids('Fixture ids, names or groups'), universe: { type: 'integer' }, start_address: { type: 'integer' } },
    },
  },
  {
    name: 'set_settings',
    description: 'Change view settings; only the given ones change. Night show = the party look (house lights off, thicker haze); turning it off restores the previous view.',
    input_schema: {
      type: 'object', additionalProperties: false,
      properties: {
        haze: { type: 'number', description: '0–1' },
        haze_uniformity: { type: 'number', description: '0 = drifting streaks, 1 = even haze' },
        air_motion: { type: 'number', description: '0–1, how fast the haze drifts' },
        house_light: { type: 'number', description: 'Room lights, 0 (dark party) – 1' },
        bloom: { type: 'number', description: 'Glow around lenses, 0–2' },
        light_power: { type: 'number', description: 'Light on floor / walls, 0–3' },
        work_lights: { type: 'boolean', description: 'Bright work lights for setting up' },
        show_labels: { type: 'boolean', description: 'Fixture name labels' },
        night_show: { type: 'boolean' },
        quality: { type: 'string', enum: ['low', 'medium', 'high', 'clip'] },
      },
    },
  },
  {
    name: 'set_view',
    description: 'Move the camera to a standard view or to one of the user\'s saved views (saved_name). "panorama" looks from where the 360° photo of the real venue was taken (only when get_scene lists a panorama). "guest" = the walk view at a guest\'s eye height, from a spot (default the dance floor); the user then walks through the hall with W A S D.',
    input_schema: {
      type: 'object', additionalProperties: false,
      properties: {
        view: { type: 'string', enum: ['perspective', 'front', 'top', 'side', 'dj', 'crowd', 'panorama', 'guest'] },
        spot: { type: 'string', enum: ['dancefloor', 'headtable', 'table', 'entrance'], description: 'For view "guest": where the guest stands' },
        saved_name: { type: 'string' },
      },
    },
  },
  {
    name: 'save_view',
    description: 'Save the current camera view under a name (★ Views); an existing view with that name is replaced.',
    input_schema: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
  },
  {
    name: 'demo',
    description: 'Built-in demo light show (for when SoundSwitch is not sending): on / off and its tempo.',
    input_schema: { type: 'object', additionalProperties: false, required: ['on'], properties: { on: { type: 'boolean' }, bpm: { type: 'number', description: '60–200' } } },
  },
];

/** Client tool used only with internet access on: the page downloads the picture through /api/assistant/image. */
const VIEW_WEB_IMAGE = {
  name: 'view_web_image',
  description: 'Look at a picture from the web (e.g. a venue gallery photo). The URL must be an image link that appeared in this conversation (search results or a fetched page). Use at most 6 per reply.',
  input_schema: { type: 'object', additionalProperties: false, required: ['url'], properties: { url: { type: 'string' } } },
};

// Anthropic server tools (run on Anthropic's side; results come back in the same response).
const WEB_TOOLS = [
  { type: 'web_search_20260318', name: 'web_search', max_uses: 5 },
  { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 8, max_content_tokens: 30000 },
];

const TOOLS = [
  {
    name: 'search_fixtures',
    description: 'Search fixture profiles by model or manufacturer name: profiles already in the project, built-in generic profiles and the Open Fixture Library. Returns ids / OFL keys to use with add_fixtures.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['query'],
      properties: { query: { type: 'string', description: 'Model and/or manufacturer, e.g. "BeamZ Panther 60" or "par rgbw"' } },
    },
  },
  {
    name: 'get_scene',
    strict: false,
    description: 'Current scene: the room (style, size, floor finish, colours), every scene object / prop (id, type, name, position, rotation, params, locked, group), every fixture (id, name, profile, kind, universe, address, channels, position, rotation) and the fixture profiles in the project (id, name, kind).',
    input_schema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'set_room',
    strict: false,
    description: 'Change the room. Only the given fields change. With a scanned venue active (room.source "scan") size, style and colours come from the scan.',
    input_schema: {
      type: 'object', additionalProperties: false,
      properties: {
        style: { type: 'string', enum: ['banquet', 'plain', 'dark'], description: 'banquet = event hall (wedding), plain = empty room, dark = club' },
        width: { type: 'number', description: 'Metres (x), 4–200' },
        depth: { type: 'number', description: 'Metres (z), 4–200' },
        height: { type: 'number', description: 'Metres, 2–40' },
        floor_finish: { type: 'string', enum: ['gloss', 'satin', 'matte'] },
        floor_color: { type: 'string', description: 'Hex colour, e.g. "#2b2725"' },
        wall_color: { type: 'string', description: 'Hex colour' },
        source: { type: 'string', enum: ['virtual', 'scan'], description: 'scan = the imported 3D scan of the real venue (only if get_scene shows room.scan); virtual = the drawn room. A scan fixes width / depth / height.' },
        features: {
          type: 'object', additionalProperties: false,
          description: 'Details of the drawn hall (styles banquet and plain; the club ignores them). Only the given fields change; get_scene shows the current ones under room.features.',
          properties: {
            chandeliers: {
              type: 'object', additionalProperties: false,
              properties: {
                count: { type: 'integer', description: '0–24; 0 = none' },
                style: { type: 'string', enum: ['crystal', 'modern'], description: 'crystal = classic gold & crystal, modern = LED ring' },
                rows: { type: 'integer', description: '1–4 rows across the room' },
                drop: { type: 'number', description: 'Metres below the ceiling, 0.3–4' },
              },
            },
            windows: {
              type: 'object', additionalProperties: false,
              properties: {
                walls: { type: 'array', items: { type: 'string', enum: ['left', 'right', 'back'] }, description: 'Walls with windows ([] = none). The back wall is behind the DJ.' },
                spacing: { type: 'number', description: 'Metres between windows, 2–12' },
                curtainColor: { type: 'string', description: 'Hex colour of the window curtains' },
              },
            },
            ceiling: {
              type: 'object', additionalProperties: false,
              properties: {
                type: { type: 'string', enum: ['flat', 'coffered', 'beams', 'tent'], description: 'tent = draped fabric ceiling (cort / baldachin), beams = wooden beams' },
                color: { type: 'string', description: 'Hex colour' },
              },
            },
            drape: { type: 'object', additionalProperties: false, properties: { on: { type: 'boolean', description: 'Chiffon drape behind the DJ' }, color: { type: 'string' } } },
            wallColors: { type: 'object', additionalProperties: false, description: 'Per wall colour (hex); null = the room wall colour', properties: { back: { type: ['string', 'null'] }, left: { type: ['string', 'null'] }, right: { type: ['string', 'null'] } } },
            wainscot: { type: 'boolean', description: 'Panelled lower wall with rails' },
            coves: { type: 'object', additionalProperties: false, properties: { on: { type: 'boolean', description: 'Warm cove light along the ceiling' }, color: { type: 'string' } } },
            uplight: { type: 'object', additionalProperties: false, properties: { on: { type: 'boolean', description: 'Coloured uplighting washing the walls' }, color: { type: 'string' } } },
          },
        },
      },
    },
  },
  {
    name: 'set_decor',
    strict: false,
    description: 'Table decor of the whole event, for every round table and the head table: chairs, tablecloth, overlay, centerpieces, flower colour, place settings. Only the given fields change; get_scene shows the current decor.',
    input_schema: {
      type: 'object', additionalProperties: false,
      properties: {
        chairs: { type: 'string', enum: ['chiavari-gold', 'chiavari-silver', 'chiavari-white', 'chiavari-clear', 'cover'], description: 'cover = white chair cover with a sash and bow' },
        sash: { type: 'string', description: 'Hex colour of the sash / bow on covered chairs (also the napkins)' },
        cushion: { type: 'string', description: 'Hex colour of the Chiavari seat cushion' },
        cloth: { type: 'string', description: 'Hex colour of the tablecloth' },
        overlay: { type: ['string', 'null'], description: 'Hex colour of a second, shorter cloth on top (napron); null = none' },
        centerpiece: { type: 'string', enum: ['tall', 'low', 'candelabra', 'none'], description: 'tall = flower ball on a tall gold stand, low = low flowers with pillar candles, candelabra = 5-candle candelabra with a flower ring, none = only votives' },
        flowers: { type: 'string', description: 'Hex colour of the flowers' },
        tableware: { type: 'boolean', description: 'Plates, glasses, cutlery and napkins at every seat' },
        reset: { type: 'boolean', description: 'true = back to the default decor' },
      },
    },
  },
  {
    name: 'add_props',
    strict: false,
    description: 'Add scene objects (props): truss, column, totem, tripod, speakerstand, speaker, sub, booth, platform, screen, wall, table, headtable, dancefloor, mirrorball, case, crowd. Returns their ids.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['props'],
      properties: {
        props: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false, required: ['type', 'position'],
            properties: {
              type: { type: 'string', enum: PROP_TYPE_IDS },
              name: { type: 'string' },
              position: point('Metres; y = 0 stands on the floor'),
              rotation: point('Degrees; default 0,0,0 (front faces the audience, +z)'),
              params: propParams('Type-specific parameters; leave out the ones that keep their default'),
            },
          },
        },
      },
    },
  },
  {
    name: 'update_props',
    strict: false,
    description: 'Move, rotate, rename or change parameters of scene objects. Locked objects (🔒) are skipped.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['props'],
      properties: {
        props: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false, required: ['id'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              position: point('New absolute position (metres)'),
              rotation: point('New absolute rotation (degrees)'),
              params: propParams('Only the given values change'),
            },
          },
        },
      },
    },
  },
  {
    name: 'remove_props',
    strict: false,
    description: 'Delete scene objects (props). Locked objects are kept. Ask the user before removing things they did not ask to remove.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['ids'],
      properties: { ids: { type: 'array', items: { type: 'string' } } },
    },
  },
  {
    name: 'add_fixtures',
    description: 'Add one or more fixtures of the same profile and place them. Give profile_id (from search_fixtures, source project/builtin) or ofl_key (source ofl).',
    input_schema: {
      type: 'object', additionalProperties: false,
      required: ['profile_id', 'ofl_key', 'mode', 'quantity', 'name_prefix', 'universe', 'start_address', 'placement'],
      properties: {
        profile_id: nullable({ type: 'string' }),
        ofl_key: nullable({ type: 'string', description: 'Open Fixture Library key, e.g. "chauvet-dj/intimidator-spot-260"' }),
        mode: nullable({ type: 'string', description: 'DMX mode name or channel count (e.g. "14ch"); null = largest mode' }),
        quantity: { type: 'integer' },
        name_prefix: nullable({ type: 'string', description: 'Names become "<prefix> 1", "<prefix> 2"…' }),
        universe: nullable({ type: 'integer' }),
        start_address: nullable({ type: 'integer', description: 'null = next free block' }),
        placement: {
          type: 'object', additionalProperties: false, required: ['surface', 'truss_id', 'position', 'spacing'],
          properties: {
            surface: { type: 'string', enum: ['truss', 'stand', 'case', 'totem', 'floor_front', 'floor_back_wall', 'left_wall', 'right_wall', 'booth', 'ceiling', 'position'], description: '"stand" = on the T-bars of the tripod stands, "case" = on top of the road cases, "totem" = on the top plates of the light totems (fixtures are spread over all of them, left to right)' },
            truss_id: nullable({ type: 'string', description: 'Target object id (from get_scene): which truss, tripod stand, case or totem; null = the main truss / all stands / all cases' }),
            position: vec('Start point for surface "position" (or to override the default start)'),
            spacing: nullable({ type: 'number', description: 'Metres between fixtures; null = spread evenly' }),
          },
        },
      },
    },
  },
  {
    name: 'move_fixtures',
    description: 'Move, rotate or aim fixtures. All given changes apply to every listed fixture.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['fixture_ids', 'move_by', 'set_position', 'rotate_by', 'set_rotation', 'aim_at'],
      properties: {
        fixture_ids: { type: 'array', items: { type: 'string' } },
        move_by: vec('Relative move in metres'),
        set_position: vec('Absolute position in metres'),
        rotate_by: vec('Relative rotation in degrees'),
        set_rotation: vec('Absolute rotation in degrees'),
        aim_at: vec('Point the beams at this point (metres)'),
      },
    },
  },
  {
    name: 'remove_fixtures',
    description: 'Delete fixtures from the project.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['fixture_ids'],
      properties: { fixture_ids: { type: 'array', items: { type: 'string' } } },
    },
  },
  ...APP_TOOLS.map((t) => ({ ...t, strict: false })),
];

/** After a mid-output refusal fallback, drop model-internal blocks that came before the last fallback marker. */
function cleanContent(content) {
  const last = content.map((b) => b.type).lastIndexOf('fallback');
  if (last < 0) return content;
  return content.filter((b, i) => i > last || !['thinking', 'redacted_thinking', 'tool_use'].includes(b.type));
}

const MAX_IMAGES = 20; // per conversation (photos the user sent + pictures the assistant looked at)

/** Photos must be base64 JPEG / PNG / WebP of at most 5 MB, at most 20 per conversation (throws a 400 in the page's language). */
function validateImages(messages, lang) {
  let count = 0;
  const check = (b) => {
    if (!b || b.type !== 'image') return;
    const src = b.source || {};
    if (src.type !== 'base64' || typeof src.data !== 'string' || !IMAGE_TYPES.has(src.media_type)) {
      throw Object.assign(new Error(tr(lang, 'Poza trebuie să fie JPEG, PNG sau WebP.')), { status: 400 });
    }
    if (src.data.length > MAX_IMAGE_BASE64) throw Object.assign(new Error(tr(lang, 'Poza e prea mare (maxim 5 MB).')), { status: 400 });
    count++;
  };
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      check(b);
      if (b && b.type === 'tool_result' && Array.isArray(b.content)) b.content.forEach(check);
    }
  }
  if (count > MAX_IMAGES) throw Object.assign(new Error(tr(lang, 'Prea multe poze în această conversație (maxim {n}). Începe o conversație nouă cu ⟲.', { n: MAX_IMAGES })), { status: 400 });
}

/**
 * Request parameters for one turn. Prompt caching: the system prompt, the last photo of the
 * conversation, and automatic caching of the growing conversation (so every tool step reads
 * the earlier ones from the cache). The page's messages are not changed.
 * opts.web adds web search / fetch (Anthropic server tools) and view_web_image;
 * opts.container continues the code-execution container the web tools use.
 */
function buildParams(model, messages, opts = {}) {
  let last = null;
  messages.forEach((m, i) => {
    if (Array.isArray(m.content)) m.content.forEach((b, j) => { if (b && b.type === 'image') last = [i, j]; });
  });
  const out = messages.map((m, i) => {
    if (!last || i !== last[0]) return m;
    return { ...m, content: m.content.map((b, j) => (j === last[1] ? { ...b, cache_control: { type: 'ephemeral' } } : b)) };
  });
  const client = TOOLS.map(({ strict, ...t }) => ({ ...t, strict: strict !== false }));
  const tools = opts.web ? [...client, { ...VIEW_WEB_IMAGE, strict: false }, ...WEB_TOOLS] : client;
  return {
    model,
    max_tokens: 16000,
    cache_control: { type: 'ephemeral' },
    system: [{ type: 'text', text: opts.web ? SYSTEM + WEB_PROMPT : SYSTEM, cache_control: { type: 'ephemeral' } }],
    tools,
    tool_choice: { type: 'auto' },
    output_config: { effort: 'medium' },
    ...(opts.container ? { container: opts.container } : {}),
    messages: out,
  };
}

const CONTAINER_ID = /^[A-Za-z0-9_-]{1,128}$/;

function createAssistant(dataDir) {
  const file = path.join(dataDir, 'assistant.json');
  let cfg = { apiKey: '', model: DEFAULT_MODEL, webTools: true };
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (_) { /* not configured yet */ }
  const save = () => fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  const key = () => cfg.apiKey || process.env.ANTHROPIC_API_KEY || '';

  let sdk = null;
  async function loadSdk(lang) {
    if (!sdk) {
      try {
        const mod = await import('@anthropic-ai/sdk');
        sdk = mod.default || mod.Anthropic || mod;
      } catch (_) {
        throw Object.assign(new Error(tr(lang, 'Lipsește pachetul @anthropic-ai/sdk. Rulează „npm install” în folderul FreeVisualizer.')), { status: 500 });
      }
    }
    return sdk;
  }

  /** Public view of the configuration (never the key). */
  function status() {
    return { configured: !!key(), source: cfg.apiKey ? 'settings' : process.env.ANTHROPIC_API_KEY ? 'env' : null, model: cfg.model, models: MODELS, webTools: cfg.webTools !== false };
  }

  function configure(body) {
    if (typeof body.apiKey === 'string') cfg.apiKey = body.apiKey.trim();
    if (body.model && MODELS[body.model]) cfg.model = body.model;
    if (typeof body.webTools === 'boolean') cfg.webTools = body.webTools;
    save();
    return status();
  }

  /**
   * One turn of the conversation; the page sends the full history (append-only).
   * opts.web: the page's choice for this conversation (internet stays off when Settings turn it off);
   * opts.container: the container id a previous turn returned.
   */
  async function turn(messages, lang, opts = {}) {
    if (!key()) throw Object.assign(new Error(tr(lang, 'Adaugă cheia API Claude în Setări → Asistent.')), { status: 400 });
    if (!Array.isArray(messages) || !messages.length) throw Object.assign(new Error(tr(lang, 'Conversație goală')), { status: 400 });
    validateImages(messages, lang);
    const Anthropic = await loadSdk(lang);
    const client = new Anthropic({ apiKey: key() });
    const web = cfg.webTools !== false && opts.web !== false;
    const container = typeof opts.container === 'string' && CONTAINER_ID.test(opts.container) ? opts.container : null;
    const params = buildParams(cfg.model, messages, { web, container });
    let response;
    try {
      response = FALLBACK_MODELS.has(cfg.model)
        ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
        : await client.messages.create(params);
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw Object.assign(new Error(tr(lang, 'Cheia API nu e validă. Verific-o în Setări → Asistent.')), { status: 401 });
      if (err instanceof Anthropic.PermissionDeniedError) throw Object.assign(new Error(tr(lang, 'Cheia API nu are acces la acest model.')), { status: 403 });
      if (err instanceof Anthropic.RateLimitError) throw Object.assign(new Error(tr(lang, 'Prea multe cereri deodată. Mai încearcă peste un minut.')), { status: 429 });
      if (err instanceof Anthropic.BadRequestError) throw Object.assign(new Error(tr(lang, 'Cerere respinsă de Claude: {err}', { err: err.message })), { status: 400 });
      if (err instanceof Anthropic.APIConnectionError) throw Object.assign(new Error(tr(lang, 'Nu mă pot conecta la Claude. Verifică internetul.')), { status: 502 });
      if (err instanceof Anthropic.APIError) throw Object.assign(new Error(tr(lang, 'Eroare Claude ({status}): {err}', { status: err.status, err: err.message })), { status: 502 });
      throw err;
    }
    return {
      content: cleanContent(response.content),
      stop_reason: response.stop_reason,
      stop_details: response.stop_details || null,
      model: response.model,
      usage: response.usage,
      container: (response.container && response.container.id) || null,
    };
  }

  return { status, configure, turn };
}

module.exports = { createAssistant, TOOLS, APP_TOOLS, WEB_TOOLS, VIEW_WEB_IMAGE, SYSTEM, WEB_PROMPT, MAX_IMAGES, MODELS, cleanContent, buildParams, validateImages, PROP_TYPE_IDS, PROP_PARAM_KEYS };

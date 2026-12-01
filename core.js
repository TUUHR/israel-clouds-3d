// לוגיקה טהורה (בלי דפדפן) - נבדקת ב-test.js
(function (root) {
  'use strict';

  const WMS = 'https://view.eumetsat.int/geoserver/wms';
  const BBOX = { west: 28, south: 26, east: 40, north: 37 };
  const FRAME_W = 480, FRAME_H = 440;
  const STEP_MS = 15 * 60 * 1000;     // לוויין Meteosat מעל האוקיינוס ההודי: תמונה כל רבע שעה
  const DELAY_MS = 25 * 60 * 1000;    // הזמן עד שתמונה חדשה מתפרסמת
  const MAX_HEIGHT = 16000;

  // מקרא הצבעים הרשמי של "גובה צמרת העננים": [מטרים, אדום, ירוק, כחול]
  const PALETTE = [[352,0,0,0],[545,26,11,0],[739,41,18,0],[932,53,23,0],[1125,79,35,0],[1318,105,45,5],[1511,119,38,37],[1704,124,35,50],[1898,140,27,79],[2123,157,18,117],[2316,174,9,154],[2509,190,1,189],[2703,181,0,196],[2896,154,0,204],[3089,117,0,216],[3282,79,0,229],[3475,57,0,236],[3669,41,0,241],[3862,4,1,253],[4055,0,19,255],[4248,0,45,255],[4441,0,60,255],[4634,0,69,255],[4828,0,95,255],[5053,0,121,255],[5246,0,146,255],[5439,0,163,255],[5633,0,169,255],[5826,0,194,255],[6019,0,220,255],[6212,0,244,255],[6405,0,246,244],[6598,0,248,226],[6792,0,235,177],[6985,0,224,128],[7178,0,214,92],[7371,0,207,67],[7564,0,198,27],[7758,10,194,0],[7951,34,200,0],[8144,52,204,0],[8369,68,208,0],[8562,83,212,0],[8756,109,219,0],[8949,134,225,0],[9142,155,230,0],[9335,164,232,0],[9528,184,237,0],[9722,208,243,0],[9915,233,249,0],[10108,245,250,0],[10301,254,251,0],[10494,254,226,0],[10687,254,201,0],[10881,254,177,0],[11074,254,168,0],[11299,254,148,0],[11492,254,128,0],[11686,254,102,0],[11879,254,77,0],[12072,254,63,0],[12265,254,53,0],[12458,254,28,0],[12651,254,3,0],[12845,238,26,26],[13038,233,37,37],[13231,218,58,58],[13424,201,88,88],[13617,183,120,120],[13811,172,140,140],[14004,166,155,155],[14197,169,169,169],[14390,181,181,181],[14616,193,193,193],[14809,205,205,205],[15002,208,208,208],[15195,218,218,218],[15388,230,230,230],[15581,243,243,243],[15775,255,255,255],[15968,255,255,255]];

  function colorToHeight(r, g, b) {
    // המקרא רציף, לכן מחפשים את הנקודה הקרובה על הקו שבין כל שתי מדרגות
    let best = 0, bestD = Infinity;
    for (let i = 0; i < PALETTE.length - 1; i++) {
      const [h0, r0, g0, b0] = PALETTE[i], [h1, r1, g1, b1] = PALETTE[i + 1];
      const dr = r1 - r0, dg = g1 - g0, db = b1 - b0;
      const len = dr * dr + dg * dg + db * db;
      const f = len ? Math.max(0, Math.min(1, ((r - r0) * dr + (g - g0) * dg + (b - b0) * db) / len)) : 0;
      const d = (r0 + f * dr - r) ** 2 + (g0 + f * dg - g) ** 2 + (b0 + f * db - b) ** 2;
      if (d < bestD) { bestD = d; best = h0 + f * (h1 - h0); }
    }
    return Math.round(best);
  }

  // הופך את פיקסלי התמונה לנתוני טקסטורה: R = גובה×כיסוי, G = כיסוי.
  // שקוף = שמיים בהירים. המכפלה בכיסוי שומרת על גובה נכון גם בשולי ענן ובמעבר בין תמונות.
  function decodeFrame(rgba) {
    const out = new Uint8Array(rgba.length / 2);
    const cache = new Map();
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 2) {
      if (rgba[i + 3] < 128) continue;
      const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
      let v = cache.get(key);
      if (v === undefined) {
        v = Math.round(colorToHeight(rgba[i], rgba[i + 1], rgba[i + 2]) / MAX_HEIGHT * 255);
        cache.set(key, v);
      }
      out[j] = v;
      out[j + 1] = 255;
    }
    return out;
  }

  // מחליק את ריבועי הלוויין: שני מעברים של ממוצע 5×5 על שני הערוצים יחד
  function smoothFrame(data, w, h) {
    let src = Float32Array.from(data), dst = new Float32Array(data.length);
    const R = 2;
    for (let pass = 0; pass < 4; pass++) {
      const across = pass % 2 === 0;
      const lines = across ? h : w, len = across ? w : h, step = (across ? 1 : w) * 2;
      for (let l = 0; l < lines; l++) {
        const base = (across ? l * w : l) * 2;
        for (let c = 0; c < 2; c++) {
          const at = (i) => src[base + c + Math.max(0, Math.min(len - 1, i)) * step];
          let sum = 0;
          for (let i = -R; i <= R; i++) sum += at(i);
          for (let i = 0; i < len; i++) {
            dst[base + c + i * step] = sum / (2 * R + 1);
            sum += at(i + R + 1) - at(i - R);
          }
        }
      }
      [src, dst] = [dst, src];
    }
    return Uint8Array.from(src, Math.round);
  }

  // זמני התמונות של השעות האחרונות, מהישנה לחדשה
  function frameTimes(now, hours) {
    const last = Math.floor((now - DELAY_MS) / STEP_MS) * STEP_MS;
    const n = Math.round(hours * 3600000 / STEP_MS);
    const times = [];
    for (let i = n; i >= 0; i--) times.push(last - i * STEP_MS);
    return times;
  }

  function mapUrl(layers, w, h, extra) {
    return WMS + '?service=WMS&version=1.3.0&request=GetMap&layers=' + layers +
      '&crs=CRS:84&bbox=' + [BBOX.west, BBOX.south, BBOX.east, BBOX.north].join(',') +
      '&width=' + w + '&height=' + h + '&format=image/png' + extra;
  }

  function frameUrl(t) {
    return mapUrl('msg_iodc:cth', FRAME_W, FRAME_H,
      '&styles=&transparent=true&time=' + new Date(t).toISOString().replace('.000Z', 'Z'));
  }

  // אזורי תצוגה. הלוויין מכסה את region; הגליל הוא חלון בתוכו
  function area(bbox) {
    const kmX = (bbox.east - bbox.west) * 111.32 * Math.cos((bbox.north + bbox.south) / 2 * Math.PI / 180);
    const kmZ = (bbox.north - bbox.south) * 111.32;
    return { bbox, kmX, halfZ: kmZ / kmX };
  }
  const AREAS = {
    region: area(BBOX),
    galil: area({ west: 34.9, south: 32.52, east: 35.8, north: 33.32 }),
    // הנוף מהבניין ברחוב הרב פנחס מילר 5, נוף הגליל (הר יונה ג'): קרקע בלבד, בלי מבנים
    nof: Object.assign(area({ west: 35.013, south: 32.458, east: 35.673, north: 32.998 }), {
      viewpoint: { lon: 35.3432, lat: 32.7284 },
      // אזור קרוב (כ-6 ק"מ) שבו מציגים בתים וכבישים בצילום חד
      near: { west: 35.3112, south: 32.7014, east: 35.3752, north: 32.7554 },
    }),
  };
  const KM_X = AREAS.region.kmX, HALF_Z = AREAS.region.halfZ;

  // מיקום (מעלות) -> מיקום בסצנה: x מזרחה בין -1 ל-1, z דרומה
  function toScene(lon, lat, a = AREAS.region) {
    const b = a.bbox;
    return [
      (lon - b.west) / (b.east - b.west) * 2 - 1,
      ((b.north - lat) / (b.north - b.south) * 2 - 1) * a.halfZ,
    ];
  }

  const esriUrl = (b, w, h) => 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=' +
    [b.west, b.south, b.east, b.north].join(',') + `&bboxSR=4326&imageSR=4326&size=${w},${h}&format=jpg&f=image`;

  // היכן החלון נמצא בתוך תמונת הלוויין: [הזזה x, הזזה y, רוחב, גובה] ביחידות 0..1
  function satRect(a) {
    const b = a.bbox, w = BBOX.east - BBOX.west, h = BBOX.north - BBOX.south;
    return [(b.west - BBOX.west) / w, (BBOX.north - b.north) / h, (b.east - b.west) / w, (b.north - b.south) / h];
  }

  const api = { PALETTE, BBOX, FRAME_W, FRAME_H, STEP_MS, DELAY_MS, MAX_HEIGHT, AREAS, KM_X, HALF_Z,
    colorToHeight, decodeFrame, smoothFrame, frameTimes, frameUrl, toScene, satRect, esriUrl };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Core = api;
})(this);

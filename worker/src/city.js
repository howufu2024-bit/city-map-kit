// 由 cities/kaohsiung/city.config.json 與 site.config.json 產生，勿手改。重新產生：node tools/platform/build_city_js.mjs
export const CITY = {
  "id": "kaohsiung",
  "address_prefix": "高雄市",
  "bounds": [
    22.4,
    120.1,
    23.5,
    121.1
  ],
  "admin": {
    "district_suffix": "區",
    "district_suffix_en": " District",
    "districts": [
      "三民區",
      "仁武區",
      "內門區",
      "六龜區",
      "前金區",
      "前鎮區",
      "大寮區",
      "大樹區",
      "大社區",
      "小港區",
      "岡山區",
      "左營區",
      "彌陀區",
      "新興區",
      "旗山區",
      "旗津區",
      "杉林區",
      "林園區",
      "桃源區",
      "梓官區",
      "楠梓區",
      "橋頭區",
      "永安區",
      "湖內區",
      "燕巢區",
      "田寮區",
      "甲仙區",
      "美濃區",
      "苓雅區",
      "茂林區",
      "茄萣區",
      "路竹區",
      "那瑪夏區",
      "阿蓮區",
      "鳥松區",
      "鳳山區",
      "鹽埕區",
      "鼓山區"
    ]
  },
  "features": {
    "transit": true,
    "weather": true,
    "theme_roads": true,
    "vessels": true,
    "landmarks": true,
    "quiz": true,
    "itineraries": true,
    "stamp_routes": true,
    "routes": true,
    "stamps": true
  },
  "weather": {
    "cwa_dataset": "F-D0047-065",
    "county": "高雄市",
    "default_district": "新興區",
    "mainland_bbox": [
      22.3,
      120.1,
      23.5,
      121.1
    ]
  },
  "transit": {
    "systems": [
      "KRTC",
      "KLRT"
    ],
    "liveposition_system": "KLRT",
    "loop_lines": {
      "KLRT": "C"
    }
  }
};
export const SITE = {
  "url": "https://khmap.08009527.xyz/",
  "visit": {
    "directory": "https://directory.08009527.xyz"
  },
  "name": {
    "zh": "高雄旅遊美食地圖",
    "zhShort": "高雄美食地圖",
    "en": "Kaohsiung Food & Travel Map",
    "enHeading": "Kaohsiung Food Map",
    "enCert": "Kaohsiung Travel & Food Map",
    "sub": "KAOHSIUNG FOOD & TRAVEL MAP"
  },
  "modules": [
    "real-terrain",
    "travel",
    "visit"
  ]
};

// 由 cities/kaohsiung/city.config.json 產生，勿手改。重新產生：node tools/platform/build_city_js.mjs
export const CITY = {
  "version": 1,
  "id": "kaohsiung",
  "name": "高雄市",
  "name_en": "Kaohsiung City",
  "origin": [
    22.6313,
    120.3019
  ],
  "timezone": "Asia/Taipei",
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
  "layout": {
    "mode": "handmade"
  },
  "order": {
    "islands": [
      "港灣老城島",
      "市中心島",
      "北高島",
      "鳳山島",
      "南港島",
      "旗津島",
      "海線島",
      "大岡山島",
      "旗美島",
      "山林原鄉島",
      "高屏溪島"
    ],
    "districts": [
      "鼓山區",
      "左營區",
      "楠梓區",
      "梓官區",
      "橋頭區",
      "大社區",
      "仁武區",
      "鳥松區",
      "鳳山區",
      "大寮區",
      "小港區",
      "前鎮區",
      "旗津區",
      "鹽埕區",
      "前金區",
      "三民區",
      "新興區",
      "苓雅區",
      "彌陀區",
      "永安區",
      "茄萣區",
      "湖內區",
      "路竹區",
      "岡山區",
      "阿蓮區",
      "燕巢區",
      "內門區",
      "田寮區",
      "甲仙區",
      "六龜區",
      "那瑪夏區",
      "杉林區",
      "美濃區",
      "旗山區",
      "大樹區",
      "桃源區",
      "茂林區",
      "林園區"
    ]
  },
  "names_en": {
    "districts": {
      "三民區": "Sanmin",
      "仁武區": "Renwu",
      "內門區": "Neimen",
      "六龜區": "Liouguei",
      "前金區": "Cianjin",
      "前鎮區": "Cianjhen",
      "大寮區": "Daliao",
      "大樹區": "Dashu",
      "大社區": "Dashe",
      "小港區": "Siaogang",
      "岡山區": "Gangshan",
      "左營區": "Zuoying",
      "彌陀區": "Mituo",
      "新興區": "Sinsing",
      "旗山區": "Cishan",
      "旗津區": "Cijin",
      "杉林區": "Shanlin",
      "林園區": "Linyuan",
      "桃源區": "Taoyuan",
      "梓官區": "Zihguan",
      "楠梓區": "Nanzih",
      "橋頭區": "Ciaotou",
      "永安區": "Yongan",
      "湖內區": "Hunei",
      "燕巢區": "Yanchao",
      "田寮區": "Tianliao",
      "甲仙區": "Jiasian",
      "美濃區": "Meinong",
      "苓雅區": "Lingya",
      "茂林區": "Maolin",
      "茄萣區": "Cieding",
      "路竹區": "Lujhu",
      "那瑪夏區": "Namasia",
      "阿蓮區": "Alian",
      "鳥松區": "Niaosong",
      "鳳山區": "Fongshan",
      "鹽埕區": "Yancheng",
      "鼓山區": "Gushan"
    },
    "islands_short": {
      "港灣老城島": "Harbor Old Town",
      "市中心島": "Downtown",
      "南港島": "South Harbor",
      "北高島": "North Kaohsiung",
      "鳳山島": "Fongshan",
      "旗津島": "Cijin",
      "海線島": "Coastal",
      "大岡山島": "Gangshan",
      "旗美島": "Cishan-Meinong",
      "山林原鄉島": "Highlands",
      "高屏溪島": "Gaoping River"
    }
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
  "transit": {
    "systems": [
      {
        "id": "KRTC",
        "lines": [
          "R",
          "O"
        ]
      },
      {
        "id": "KLRT",
        "lines": [
          "C"
        ],
        "ref_prefix": "C"
      }
    ],
    "station_networks": [
      "高雄捷運",
      "環狀輕軌"
    ],
    "liveposition_system": "KLRT",
    "station_en_fallback": {
      "RK1": "Gangshan",
      "R23": "Ciaotou",
      "R24": "Kaohsiung Medical University Gangshan Hospital"
    }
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
    ],
    "station_en": {
      "高雄": "Kaohsiung",
      "新興": "Sinsing",
      "前鎮": "Cianjhen",
      "小港": "Siaogang",
      "鳳山": "Fongshan",
      "左營": "Zuoying",
      "楠梓": "Nanzih",
      "三民": "Sanmin",
      "苓雅": "Lingya",
      "鼓山": "Gushan",
      "旗津": "Cijin",
      "鹽埕": "Yancheng",
      "前金": "Cianjin",
      "仁武": "Renwu",
      "大寮": "Daliao",
      "林園": "Linyuan",
      "岡山": "Gangshan",
      "橋頭": "Ciaotou",
      "路竹": "Lujhu",
      "燕巢": "Yanchao",
      "大樹": "Dashu",
      "鳥松": "Niaosong",
      "旗山": "Cishan",
      "美濃": "Meinong",
      "六龜": "Liouguei",
      "甲仙": "Jiasian",
      "杉林": "Shanlin",
      "內門": "Neimen",
      "田寮": "Tianliao",
      "阿蓮": "Alian",
      "湖內": "Hunei",
      "茄萣": "Cieding",
      "彌陀": "Mituo",
      "梓官": "Zihguan",
      "永安": "Yongan",
      "大社": "Dashe",
      "桃源": "Taoyuan",
      "茂林": "Maolin",
      "那瑪夏": "Namasia",
      "寶來": "Baolai",
      "鳳森": "Fengsen",
      "高雄燈塔": "Kaohsiung Lighthouse",
      "月眉": "Yuemei",
      "美瓏山": "Meilongshan",
      "阿公店": "Agongdian",
      "古亭坑": "Gutingkeng",
      "六龜林試": "Lioukuei Research Center",
      "復興": "Fuxing",
      "農試鳳山分所": "Fengshan Tropical Horticultural of TARI"
    }
  },
  "theme_roads": {
    "prefixes": [
      "一心",
      "二聖",
      "三多",
      "四維",
      "五福",
      "六合",
      "七賢",
      "八德",
      "九如",
      "十全"
    ]
  },
  "vessels": {
    "airport": {
      "lat": 22.5764,
      "lng": 120.3529,
      "district": "小港區",
      "runwayLen": 28,
      "runwayWidth": 1.7,
      "taxiOffset": 1.7,
      "keepoutPad": 1.6
    },
    "names": {
      "airport": [
        "高雄國際機場・小港",
        "Kaohsiung Int'l Airport"
      ],
      "harbor_port": [
        "高雄港",
        "Kaohsiung Port"
      ],
      "harbor_cargo": [
        "高雄港小貨輪",
        "Kaohsiung Port Freighter"
      ]
    }
  }
};

// 由 site.config.json 產生，勿手改。重新產生：node tools/platform/build_site.mjs
export const SITE = {
  "version": 1,
  "id": "kaohsiung",
  "url": "https://khmap.08009527.xyz/",
  "api": "https://khmap-api.08009527.xyz",
  "endpoints": {
    "weather": "/api/weather",
    "transit": "/api/transit",
    "visitStatus": "/api/visit/status"
  },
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
  "city": {
    "zh": "高雄",
    "en": "Kaohsiung"
  },
  "brand": {
    "color": "#ff8fab",
    "logo": "/img/logo.png",
    "ogImage": "/og-image.png"
  },
  "card": {
    "center": {
      "lat": 22.63,
      "lng": 120.3
    }
  },
  "footer": [
    {
      "zh": "文字版目錄",
      "en": "Text directory",
      "href": "/list/",
      "hrefEn": "/en/list/"
    },
    {
      "zh": "隱私權政策",
      "en": "Privacy Policy",
      "href": "/privacy/",
      "hrefEn": "/en/privacy/"
    },
    {
      "zh": "服務條款",
      "en": "Terms of Service",
      "href": "/terms/",
      "hrefEn": "/en/terms/"
    },
    {
      "zh": "©2026 霍家私塾",
      "href": "https://huobest.com/",
      "external": true
    },
    {
      "zh": "地圖資料 © OpenStreetMap 貢獻者",
      "en": "Map data © OpenStreetMap contributors",
      "href": "https://www.openstreetmap.org/copyright",
      "external": true
    }
  ],
  "modules": [
    "real-terrain",
    "travel",
    "visit"
  ]
};

"""馬祖題庫產生器（cities/matsu/data/quiz/quiz.json 的唯一來源）。

quiz.json 由本檔產生，請改本檔再重跑，不要手改 quiz.json：
  CITY_DIR=cities/matsu .venv/Scripts/python -u -X utf8 cities/matsu/tools/gen_quiz.py
產生後以 CITY_DIR=cities/matsu tools/quiz/check_quiz.py 驗證。

來源規則（doc/plan-matsu-d8-20261211.md 2.5 節）：只用 research.quiz.source_hosts 內的網頁；
每題事實都已實際讀過來源頁面，查證日期記在 CHECKED。不編造、不憑記憶出題。
"""
import json
import os
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[3]
CHECKED = "2026-12-11"


def W(t):
    return "https://zh.wikipedia.org/zh-tw/" + quote(t, safe="()_,")


# 塊名 -> 英文（等於 city.config.json 的 layout.piece_en；check_quiz 會比對）
PIECE_EN = {"南竿": "Nangan", "北竿": "Beigan", "高登": "Gaodeng", "大坵": "Daqiu",
            "亮島": "Liangdao", "東莒": "Dongju", "西莒": "Xiju", "東引": "Dongyin"}

# question tuple: (q, q_en, right, [wrong1, wrong2], right_en, [wrong1_en, wrong2_en], explain, explain_en, poi, [sources])
D = []


def add(zh, qs):
    D.append((zh, qs))


add("南竿", [
    ("南竿島的最高峰雲台山，海拔約多少公尺？",
     "About how high above sea level is Yuntai Mountain, the highest peak in Nangan?",
     "約 248 公尺", ["約 148 公尺", "約 348 公尺"], "About 248 meters", ["About 148 meters", "About 348 meters"],
     "雲台山海拔 248 公尺，是南竿鄉的最高峰，也是馬祖列島第二高峰；最高峰在北竿鄉的壁山。",
     "Yuntai Mountain stands 248 meters above sea level. It is the highest peak in Nangan Township and the second highest in the Matsu Islands; the highest is Bishan in Beigan Township.",
     "mz-0004", [W("南竿鄉")]),
    ("依馬祖人的說法，媽祖遺體漂流上岸後葬在南竿的哪裡，這座島因而被稱為「媽祖島」，後來改稱「馬祖」？",
     "According to Matsu people, where in Nangan was Mazu buried after her body drifted ashore, giving the island the name 'Mazu Island', later written 'Matsu'?",
     "馬港天后宮宮內的靈穴石棺", ["雲台山山頂的岩洞", "福澳港碼頭旁的海灘"], "A stone coffin in a burial niche inside Magang Tianhou Temple", ["A rock cave at the summit of Yuntai Mountain", "The beach beside Fu'ao Harbor"],
     "馬祖人認為媽祖葬於南竿馬港天后宮宮內的靈穴石棺中，島因此被稱為媽祖島，後來改為馬祖，這也是馬祖地名的由來。",
     "Matsu people hold that Mazu was buried in a stone coffin in a burial niche inside Magang Tianhou Temple in Nangan. The island was therefore called Mazu Island and later Matsu, which is where the name Matsu comes from.",
     None, [W("南竿鄉")]),
    ("馬祖自 1956 年起實施戰地政務，到哪一年解除？",
     "Matsu was placed under wartime administration from 1956. In which year was it lifted?",
     "1992 年", ["1987 年", "2000 年"], "1992", ["1987", "2000"],
     "1956 年 7 月馬祖戰地政務委員會成立，開始長達三十六年的戰地政務時期，至 1992 年解除。",
     "The Matsu War Zone Administration Committee was set up in July 1956, beginning 36 years of wartime administration that ended in 1992.",
     None, [W("南竿鄉")]),
])

add("北竿", [
    ("馬祖列島裡最高的山，位在北竿島，這座山叫什麼名字？",
     "What is the name of the highest mountain in the Matsu Islands, located on Beigan Island?",
     "壁山", ["雲台山", "芹山"], "Bishan", ["Yuntai Mountain", "Qinshan"],
     "壁山是連江縣第一高山，位在北竿島；雲台山在南竿，為第二高峰，北竿的芹山排第三。",
     "Bishan on Beigan Island is the highest mountain in Lienchiang County. Yuntai Mountain in Nangan is second, and Qinshan in Beigan is third.",
     "mz-0007", [W("北竿鄉"), W("南竿鄉")]),
    ("北竿的芹壁村保存閩東建築，素有什麼美稱？",
     "Qinbi Village in Beigan preserves Eastern Fujian architecture. What nickname is it known by?",
     "亞洲地中海", ["東方威尼斯", "亞洲阿爾卑斯"], "The Mediterranean of Asia", ["The Venice of the East", "The Alps of Asia"],
     "芹壁村是閩東建築保存重點村落，素有「亞洲地中海」之稱，村前海面有一座狀似烏龜的龜島。",
     "Qinbi Village is a key village for preserving Eastern Fujian architecture and is known as the Mediterranean of Asia. Offshore lies Turtle Island, which looks like a turtle.",
     "mz-0006", [W("北竿鄉")]),
    ("北竿機場是在哪一年啟用的？",
     "In which year did Beigan Airport open?",
     "1994 年", ["1984 年", "2003 年"], "1994", ["1984", "2003"],
     "北竿機場於 1994 年 1 月啟用；2003 年 1 月南竿機場落成後，北竿不再是馬祖空中交通的主要門戶。",
     "Beigan Airport opened in January 1994. After Nangan Airport was completed in January 2003, Beigan was no longer the main air gateway to Matsu.",
     "mz-0092", [W("北竿鄉")]),
])

add("高登", [
    ("高登島在行政上隸屬於哪一個鄉？",
     "Which township does Gaodeng Island belong to administratively?",
     "北竿鄉", ["南竿鄉", "東引鄉"], "Beigan Township", ["Nangan Township", "Dongyin Township"],
     "高登島屬於北竿島的離島，行政上隸屬連江縣北竿鄉芹壁村。",
     "Gaodeng Island is an outlying island of Beigan and belongs administratively to Qinbi Village in Beigan Township, Lienchiang County.",
     None, [W("高登島")]),
    ("高登島原本的名稱是什麼？",
     "What was Gaodeng Island's original name?",
     "下目島", ["上目島", "橫山島"], "Xiamu Island", ["Shangmu Island", "Hengshan Island"],
     "高登島原名下目島，屬於馬祖列島北竿島的離島。",
     "Gaodeng Island was originally named Xiamu Island and is an outlying island of Beigan in the Matsu Islands.",
     None, [W("高登島")]),
    ("高登島在馬祖列島中有什麼特點？",
     "What is Gaodeng Island known for among the Matsu Islands?",
     "最接近中國大陸的島嶼", ["面積最大的島嶼", "最高峰所在的島嶼"], "It is the island closest to mainland China", ["It is the largest island", "It is home to the highest peak"],
     "高登島是馬祖列島中最接近中國大陸的島嶼，因此具有重要的戰略意義。",
     "Gaodeng Island is the island in the Matsu Islands closest to mainland China, which gives it great strategic importance.",
     None, [W("高登島")]),
])

add("大坵", [
    ("大坵島近年以哪一種動物的生態而聞名？",
     "Which animal has made Daqiu Island well known in recent years?",
     "台灣梅花鹿", ["台灣黑熊", "台灣獼猴"], "Formosan sika deer", ["Formosan black bear", "Formosan macaque"],
     "大坵島近年發展台灣梅花鹿生態而著名；1996 年駐軍撤離後，島上只剩梅花鹿居住，2009 年起推出登島賞鹿行程。",
     "Daqiu Island has become well known in recent years for its Formosan sika deer. After the garrison left in 1996 only deer lived on the island, and deer-watching trips began in 2009.",
     "mz-0057", [W("大坵島")]),
    ("大坵島距離北竿島約多遠？",
     "About how far is Daqiu Island from Beigan Island?",
     "約 200 公尺", ["約 2 公里", "約 20 公里"], "About 200 meters", ["About 2 kilometers", "About 20 kilometers"],
     "大坵島距北竿僅約 200 公尺，位在北竿北方、鄰近高登島。",
     "Daqiu Island is only about 200 meters from Beigan, lying north of Beigan and close to Gaodeng Island.",
     None, [W("大坵島")]),
    ("早年大坵島上的居民，大部分來自哪裡？",
     "Where did most of the early residents of Daqiu Island come from?",
     "長樂與連江的沿海", ["金門與廈門的沿海", "臺灣西部的沿海"], "The coasts of Changle and Lianjiang", ["The coasts of Kinmen and Xiamen", "The west coast of Taiwan"],
     "早年島上居民大部分來自長樂和連江沿海，是漁民在漁汛期短暫居住之處；居民陸續外移，1990 年前全數搬離。",
     "Most early residents came from the coasts of Changle and Lianjiang; fishermen stayed there briefly during the fishing season. Residents gradually moved away and all had left by 1990.",
     None, [W("大坵島")]),
])

add("亮島", [
    ("亮島原稱「浪島」，改名「亮島」是呼應哪一句期許？",
     "Liangdao was once called 'Langdao'. Which phrase of aspiration does the new name echo?",
     "島立天中，亮照大陸", ["光耀海疆，永固邊防", "浪靜風平，漁舟唱晚"], "'An island standing in the heavens, lighting up the mainland'", ["'Shining over the seas, guarding the frontier forever'", "'Calm waves and gentle winds, fishing boats singing at dusk'"],
     "亮島舊稱浪島，後來因呼應「島立天中，亮照大陸」的期許而更名為亮島。",
     "Liangdao was formerly called Langdao and was renamed Liangdao to echo the phrase 'an island standing in the heavens, lighting up the mainland'.",
     None, [W("亮島")]),
    ("2012 年在亮島挖掘出的新石器時代人骨，被命名為什麼？",
     "What name was given to the Neolithic human remains excavated on Liangdao in 2012?",
     "亮島人", ["左鎮人", "長濱人"], "Liangdao Man", ["Zuozhen Man", "Changbin Man"],
     "2012 年連江縣政府與中央研究院歷史語言研究所合作，在亮島挖掘出距今約 8,300 至 7,900 多年的人骨，命名為亮島人。",
     "In 2012 the Lienchiang County Government and Academia Sinica's Institute of History and Philology excavated human remains about 8,300 to 7,900 years old on Liangdao and named them Liangdao Man.",
     None, [W("亮島")]),
    ("亮島位在馬祖列島的哪兩個島嶼之間？",
     "Liangdao lies between which two islands of the Matsu Islands?",
     "北竿與東引", ["南竿與東莒", "東莒與西莒"], "Beigan and Dongyin", ["Nangan and Dongju", "Dongju and Xiju"],
     "亮島位於馬祖列島北竿與東引之間，隸屬連江縣北竿鄉橋仔村。",
     "Liangdao lies between Beigan and Dongyin in the Matsu Islands and belongs to Qiaozai Village in Beigan Township, Lienchiang County.",
     None, [W("亮島")]),
])

add("東莒", [
    ("東莒島的舊稱是什麼？",
     "What was Dongju Island formerly called?",
     "東犬島", ["東湧島", "東引島"], "Dongquan Island", ["Dongyong Island", "Dongyin Island"],
     "東莒島又稱東犬島；1971 年白犬鄉更名莒光鄉後，東犬島改稱東莒島。",
     "Dongju Island was also known as Dongquan Island; it was renamed Dongju Island after Baiquan Township became Juguang Township in 1971.",
     None, [W("東莒島")]),
    ("1971 年東犬島更名為東莒島，新名稱取自哪一句標語？",
     "In 1971 Dongquan Island was renamed Dongju Island. Which slogan does the new name come from?",
     "毋忘在莒", ["反攻大陸", "保密防諜"], "'Never forget Ju'", ["'Retake the mainland'", "'Guard secrets against spies'"],
     "1971 年 11 月政府將白犬鄉更名莒光鄉，以示毋忘在莒，東犬島因此更名為東莒島。",
     "In November 1971 the government renamed Baiquan Township as Juguang Township to signify 'never forget Ju', and Dongquan Island became Dongju Island.",
     None, [W("東莒島")]),
    ("東莒島上的哪一處，是莒光鄉第一處國定古蹟？",
     "Which site on Dongju Island is the first nationally designated historic site in Juguang Township?",
     "東犬燈塔（東莒島燈塔）", ["大埔石刻", "田沃村五靈公廟"], "Dongquan Lighthouse (Dongju Island Lighthouse)", ["Dapu Stone Inscription", "Wulinggong Temple in Tianwo Village"],
     "東犬燈塔是莒光鄉第一處國定古蹟；大埔石刻為縣定古蹟，田沃村五靈公廟為歷史建築。",
     "Dongquan Lighthouse is the first nationally designated historic site in Juguang Township. The Dapu Stone Inscription is a county-designated site and Wulinggong Temple in Tianwo Village is a historic building.",
     "mz-0010", [W("東莒島"), W("東莒島燈塔")]),
])

add("西莒", [
    ("莒光鄉公所設在哪一座島上？",
     "On which island is the Juguang Township office located?",
     "西莒島", ["東莒島", "南竿島"], "Xiju Island", ["Dongju Island", "Nangan Island"],
     "西莒島自 1970 年以後為莒光鄉公所駐地，島上有青帆、西坵、田沃 3 村。",
     "Since 1970 Xiju Island has been the seat of the Juguang Township office, and the island has three villages: Qingfan, Xiqiu and Tianwo.",
     None, [W("西莒島"), W("東莒島")]),
    ("西莒島的舊稱是什麼？",
     "What was Xiju Island formerly called?",
     "西犬島", ["西引島", "西洋島"], "Xiquan Island", ["Xiyin Island", "Xiyang Island"],
     "西莒島又稱西犬島；1971 年白犬鄉更名莒光鄉後，西犬島改稱西莒島。",
     "Xiju Island was also known as Xiquan Island; it was renamed Xiju Island after Baiquan Township became Juguang Township in 1971.",
     None, [W("西莒島")]),
    ("1949 年後西莒島成為前線基地，駐軍期間商貿興盛，一度被稱為什麼？",
     "After 1949 Xiju Island became a frontline base, and its trade flourished during the garrison period. What was it once nicknamed?",
     "小香港", ["小上海", "小東京"], "Little Hong Kong", ["Little Shanghai", "Little Tokyo"],
     "國軍東海部隊和美國西方公司駐紮期間，西莒的商貿地位一度加強，曾被稱為「小香港」。",
     "While the ROC military's East Sea force and the American Western Company were stationed there, Xiju's role in trade grew stronger and it was once called 'Little Hong Kong'.",
     None, [W("西莒島")]),
])

add("東引", [
    ("東引島的舊稱是什麼？",
     "What was Dongyin Island formerly called?",
     "東湧島", ["東犬島", "東莒島"], "Dongyong Island", ["Dongquan Island", "Dongju Island"],
     "東引島亦稱東引，是連江縣東引鄉的主島嶼，舊稱東湧島。",
     "Dongyin Island, also called Dongyin, is the main island of Dongyin Township in Lienchiang County. It was formerly called Dongyong Island.",
     None, [W("東引島")]),
    ("東引島燈塔（東湧燈塔）是在哪一年落成的？",
     "In which year was Dongyin Island Lighthouse (Dongyong Lighthouse) completed?",
     "1904 年", ["1928 年", "1949 年"], "1904", ["1928", "1949"],
     "東湧燈塔完工於清光緒 30 年（1904 年），1958 年至 1989 年因軍事理由暫停使用，1989 年恢復運作。",
     "Dongyong Lighthouse was completed in 1904, the 30th year of the Guangxu reign. It was out of use from 1958 to 1989 for military reasons and resumed operation in 1989.",
     "mz-0016", [W("東引島燈塔")]),
    ("東引島經中柱島，和西引島（清水島）用什麼相連？",
     "Dongyin Island is linked through Zhongzhu Island to Xiyin Island (Qingshui Island). What connects them?",
     "中柱堤", ["南北竿大橋", "大坵橋"], "The Zhongzhu Causeway", ["The Nangan-Beigan Bridge", "The Daqiu Bridge"],
     "東引分為東引、西引（又名清水島）兩島，目前東引島經中柱島（又稱中引），與西引島以中柱堤相連。",
     "Dongyin consists of two islands, Dongyin and Xiyin (also called Qingshui Island). Dongyin Island is now linked through Zhongzhu Island (also called Zhongyin) to Xiyin Island by the Zhongzhu Causeway.",
     None, [W("東引島")]),
])

assert len(D) == 8 and set(d[0] for d in D) == set(PIECE_EN)
out = {"version": 1, "districts": {}}
for di, (zh, qs) in enumerate(D):
    assert len(qs) == 3, zh
    en = PIECE_EN[zh]
    code = en.lower()
    items = []
    for qi, t in enumerate(qs):
        q, q_en, r, w, r_en, w_en, ex, ex_en, poi, src = t
        ans = (di + qi) % 3
        opts = list(w); opts.insert(ans, r)
        opts_en = list(w_en); opts_en.insert(ans, r_en)
        items.append({
            "id": "q-%s-%d" % (code, qi + 1), "q": q, "q_en": q_en,
            "options": opts, "options_en": opts_en, "answer": ans,
            "explain": ex, "explain_en": ex_en, "poi": poi, "sources": src,
            "checked": CHECKED,
        })
    out["districts"][zh] = {"name_en": en, "questions": items}

dest = str(ROOT / "cities" / "matsu" / "data" / "quiz")
os.makedirs(dest, exist_ok=True)
with open(os.path.join(dest, "quiz.json"), "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=2)
print("ok", sum(len(v["questions"]) for v in out["districts"].values()))

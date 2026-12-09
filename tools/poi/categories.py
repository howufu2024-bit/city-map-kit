# -*- coding: utf-8 -*-
"""景點類別與 3D 類別模型對應表（merge_poi、check_research、seed_from_research 共用）。
MODEL_MAP 前 24 項與 2026-12-07 前 merge_poi.py 內的舊表逐字相同；另加 transport。
subcategory（研究檔選填）決定模型時優先於 category；未帶 subcategory 的種子，結果與舊表相同。
"""

# category -> 3D 類別模型代碼（12 種：stall shop cafe icecart temple park tower museum market beach mountain oldstreet；subcategory 另有 7 種專用模型，見下方 SUBCATEGORY_MODEL）
MODEL_MAP = {
    # food
    'breakfast': 'shop',
    'snack': 'stall',
    'noodle': 'stall',
    'rice': 'shop',
    'seafood': 'shop',
    'hotpot': 'shop',
    'dessert': 'cafe',
    'ice': 'icecart',
    'cafe': 'cafe',
    'drink': 'stall',
    'bakery': 'shop',
    'restaurant': 'shop',
    # spot
    'landmark': 'tower',
    'museum': 'museum',
    'art': 'museum',
    'park': 'park',
    'temple': 'temple',
    'historic': 'oldstreet',
    'beach': 'beach',
    'viewpoint': 'mountain',
    'market': 'market',
    'nightmarket': 'market',
    'shopping': 'shop',
    'nature': 'park',
    # 交通（港口、機場；以 subcategory 細分）
    'transport': 'market',
}
FOOD_CATS = ['breakfast', 'snack', 'noodle', 'rice', 'seafood', 'hotpot', 'dessert', 'ice', 'cafe', 'drink', 'bakery', 'restaurant']
SPOT_CATS = ['landmark', 'museum', 'art', 'park', 'temple', 'historic', 'beach', 'viewpoint', 'market', 'nightmarket', 'shopping', 'nature']

# subcategory -> 模型。步驟 1 先指向最接近的既有模型；步驟 7 起指向專用的新模型（web/js/poi-models.js 的 tunnel、fort、village、monument、lighthouse、pier、airport）
# statue（媽祖巨神像）沒有專用模型：featured 時用地標造型，其餘沿用 tower
SUBCATEGORY_MODEL = {
    'tunnel': 'tunnel',
    'fort': 'fort',
    'village': 'village',
    'monument': 'monument',
    'lighthouse': 'lighthouse',
    'statue': 'tower',
    'harbor': 'pier',
    'airport': 'airport',
}


def model_for(category, subcategory=None):
    """回傳類別模型代碼；subcategory 有對應時優先，否則依 category。未知 category 拋 KeyError。"""
    if subcategory and subcategory in SUBCATEGORY_MODEL:
        return SUBCATEGORY_MODEL[subcategory]
    return MODEL_MAP[category]

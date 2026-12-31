#!/usr/bin/env python3
# 生成 PDF 内嵌「阿里妈妈方圆体」子集：将可变 woff2 静态实例化后子集化，
# 输出 templates/pdf-fonts.js（base64 TTF + 字符→GID + 字宽表），供印刷 PDF 矢量文字使用。
import base64, json, pathlib, re, urllib.request
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools import subset

ROOT = pathlib.Path(__file__).resolve().parent.parent
# 字体源文件不进 skill 包（解压后须 ≤3MB）；运行时由 /api/font-download 从 OSS 按需下载，
# 本脚本只在需要重新生成 pdf-fonts.js 时按同一 OSS 地址取源并缓存到运行数据目录。
# OSS 原版为可变 woff2（2408604 B），当前 Chromium 可直接加载；包内不再内置静态修复版。
OSS_FONT_URL = 'https://agent-box.oss-cn-beijing.aliyuncs.com/fonts/AlimamaFangYuanTiVF-Thin.woff2'
SRC = ROOT / 'templates' / 'AlimamaFangYuanTiVF-Thin.woff2'
CACHE = ROOT.parent / '_bxh-data' / '_library' / 'fonts' / 'AlimamaFangYuanTiVF-Thin.woff2'
OUT = ROOT / 'templates' / 'pdf-fonts.js'
SRC_PATH = SRC

def ensure_src():
    if SRC.exists():
        return SRC
    if CACHE.exists() and CACHE.stat().st_size > 100000:
        return CACHE
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(OSS_FONT_URL, headers={'Referer': 'https://box.qianqianquege.com/'})
    with urllib.request.urlopen(req, timeout=30) as r, open(CACHE, 'wb') as f:
        f.write(r.read())
    print('downloaded font source from OSS ->', CACHE)
    return CACHE

def collect_chars():
    chars = set(chr(c) for c in range(0x20, 0x7f))
    app = (ROOT / 'templates' / 'app.js').read_text(encoding='utf-8').splitlines()
    for line in app[4330:5120]:
        chars.update(line)
    lib = (ROOT / '..' / '_bxh-data' / '_library' / 'workbench.html')
    if lib.exists():
        s = lib.read_text(encoding='utf-8')
        for m in re.findall(r"'([一-鿿0-9A-Za-z()（） ·\-]+)'", s):
            if any('一' <= c <= '鿿' for c in m) and len(m) < 40:
                chars.update(m)
    extra = ('盒子工坊让包装设计更简单内尺寸外尺寸制造材质厚度出血线备注盒形代码展开面积'
             '切割折叠外侧面工艺面内容图片面积尺寸无烫金击凸压凹光油过膜平张圆角毫米克重'
             '白卡灰底白瓦楞牛皮特种手机钢化膜封套包装设计印刷模切粘口刀版正数反内侧外'
             '左右上下中大小高低厚薄宽长直角异形插舌摇盖底盖侧片件套箱袋卡封口开关预览'
             '导出保存删除新建打印参考估算配置参数说明颜色黑红蓝绿金银透明哑光亮光定制'
             '打样生产单价数量金额合计小计万元斤米版税利润率元张（）：；，。、·—／×'
             # 烘焙 / 食品 / 礼盒 / 促销高频字：避免 PDF 文字回退到未内嵌的 STSong-Light
             '满甜蛋糕日现烤新鲜出炉手作匠心烘焙面包吐司饼干曲奇慕斯奶油芝士巧克力草莓'
             '芒果抹茶红豆芋泥肉松蛋黄酥月饼粽子冰糖雪梨柠檬蜂蜜咖啡奶茶果汁气泡水酸奶'
             '布丁提拉米苏千层瑞士卷蛋挞麻薯泡芙甜甜圈马卡龙冰淇淋雪糕甜品下午茶早餐'
             '午餐晚餐零食礼盒套装限定新款热卖爆款推荐经典原味香浓酥脆软糯绵密丝滑清爽'
             '微甜低糖无添加纯手工每日现做当日发货顺丰冷链保鲜冷藏冷冻保质期生产日期'
             '配料表净含量储存方式食用方法温馨提示感谢惠顾欢迎光临品质保证正品防伪扫码'
             '查询客服热线售后服务退换货保修')
    chars.update(extra)
    # 一并收集已有设计稿的真实文案，确保重生成子集后既有设计导出不缺字
    designs = ROOT.parent / '_bxh-data' / '_library' / 'designs'
    if designs.exists():
        for fp in designs.glob('*/design.json'):
            try:
                d = json.loads(fp.read_text(encoding='utf-8'))
                for v in (d.get('copy') or {}).values():
                    chars.update(str(v))
                for side in ('front', 'back'):
                    for fl in (d.get('floats') or {}).get(side, []):
                        content = (fl.get('text') or {}).get('content')
                        if content: chars.update(str(content))
            except Exception:
                pass
    return ''.join(sorted(chars))

def build(weight, suffix, chars):
    f = TTFont(str(SRC_PATH))
    # OSS 源为可变字体，按字重实例化；若本地放有静态实例化修复版则直接复用。
    inst = instantiateVariableFont(f, {'wght': weight, 'BEVL': 1}, inplace=False) if 'fvar' in f else f
    opt = subset.Options()
    opt.drop_tables += ['GPOS', 'GSUB', 'GDEF', 'fvar', 'gvar', 'STAT', 'DSIG']
    opt.retain_gids = False
    opt.notdef_outline = True
    s = subset.Subsetter(options=opt)
    s.populate(text=chars)
    s.subset(inst)
    cmap = inst.getBestCmap()
    glyphOrder = inst.getGlyphOrder()
    gidOf = {name: i for i, name in enumerate(glyphOrder)}
    hmtx = inst['hmtx']
    widths = [hmtx[name][0] for name in glyphOrder]
    head, hhea, os2, post = inst['head'], inst['hhea'], inst['OS/2'], inst['post']
    import io
    buf = io.BytesIO()
    inst.flavor = None
    inst.save(buf)
    data = buf.getvalue()
    charToGid = {ch: gidOf[cmap[ord(ch)]] for ch in chars if ord(ch) in cmap}
    return {
        'name': 'BXHAlimamaFangYuanTi-' + suffix,
        'b64': base64.b64encode(data).decode('ascii'),
        'bytes': len(data),
        'upm': head.unitsPerEm,
        'bbox': [head.xMin, head.yMin, head.xMax, head.yMax],
        'ascent': hhea.ascent,
        'descent': hhea.descent,
        'capHeight': os2.sCapHeight or hhea.ascent,
        'stemV': os2.sTypoAscender and 80 or 80,
        'italicAngle': int(post.italicAngle),
        'chars': charToGid,
        'widths': widths,
    }

def main():
    global SRC_PATH
    SRC_PATH = ensure_src()
    chars = collect_chars()
    data = {
        'regular': build(400, 'Regular', chars),
        'bold': build(700, 'Bold', chars),
    }
    OUT.write_text('window.__BXH_PDF_FONTS__=' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + ';\n', encoding='utf-8')
    print('chars', len(chars), 'regular', data['regular']['bytes'], 'bold', data['bold']['bytes'], '->', OUT)

if __name__ == '__main__':
    main()

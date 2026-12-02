"""真实地图（服务端静态图代理）验收脚本。

用法：
  失败路径：先以 AMAP_WEB_SERVICE_KEY=<任意值> AMAP_STATIC_BASE=http://127.0.0.1:9 启动替身服务，
            再 `python tests/amap_check.py failure http://127.0.0.1:4174`
  真实验收：先 `npm start`，再 `python tests/amap_check.py real`
脚本不点击任何导航链接；输出与截图均脱敏，不含密钥。
"""
import json
import re
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

sys.stdout.reconfigure(encoding='utf-8')
ROOT = Path(__file__).resolve().parent
MODE = sys.argv[1] if len(sys.argv) > 1 else 'real'
BASE = sys.argv[2] if len(sys.argv) > 2 else 'http://127.0.0.1:4173'
ORIGINS = [(1, 121.40, 31.20, '测试起点甲'), (2, 121.50, 31.22, '测试起点乙')]


def env_values():
    env_file = ROOT.parent / '.env'
    values = []
    if env_file.exists():
        for line in env_file.read_text(encoding='utf-8').splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                value = line.split('=', 1)[1].strip()
                if len(value) >= 8:
                    values.append(value)
    return values


SECRETS = env_values()


def redact(value):
    text = str(value)
    for secret in SECRETS:
        text = text.replace(secret, '[REDACTED]')
    return text


def strip_key(url):
    return re.sub(r'(key|jscode)=[^&]*', r'\1=[REDACTED]', url)


def save_origin(page, member, lng, lat, label, connected=True):
    page.locator(f'[data-action="member"][data-id="{member}"]').click()
    expect(page.locator('#member-form')).to_be_visible()
    page.locator('#member-name').fill(label)
    page.locator('#origin-label').fill(label)
    page.locator('#origin-lng').fill(str(lng))
    page.locator('#origin-lat').fill(str(lat))
    page.locator('#origin-system').select_option('gcj02')
    if connected:
        page.locator('#origin-consent').check()
    page.locator('#point-confirm').check()
    page.locator('#save-member').click()
    expect(page.locator('dialog')).not_to_be_visible(timeout=30000)


report = {'mode': MODE, 'base': BASE, 'checks': [], 'page_errors': [], 'csp_violations': [],
          'amap_requests': [], 'success': False}

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True)
    context = browser.new_context(viewport={'width': 1440, 'height': 1100}, locale='zh-CN')
    page = context.new_page()
    page.on('pageerror', lambda error: report['page_errors'].append(redact(error).splitlines()[0][:300]))
    page.on('console', lambda message: report['csp_violations'].append(redact(message.text)[:300])
            if message.type == 'error' and ('Content Security Policy' in message.text or message.text.startswith('Refused to')) else None)
    page.on('request', lambda request: report['amap_requests'].append(strip_key(redact(request.url))[:160])
            if ('amap.com' in request.url or 'autonavi.com' in request.url) else None)

    def on_response(response):
        if response.url.endswith('/api/plan') and response.request.method == 'POST':
            try:
                body = response.json()
                report['plan_smoke'] = {'status': response.status,
                                        'venues': [{'name': v['name'], 'max_minutes': round(v['max']), 'times': [round(t) for t in v['times']]} for v in body.get('venues', [])[:3]],
                                        'routePairs': body.get('meta', {}).get('routePairs'), 'city': body.get('meta', {}).get('city')}
            except Exception as error:
                report['plan_smoke'] = {'status': response.status, 'error': redact(str(error))[:200]}

    page.on('response', on_response)
    try:
        page.goto(BASE, timeout=20000)
        page.wait_for_selector('.connected', timeout=10000)
        config = page.evaluate("fetch('/api/config').then(r => r.json())")
        report['config_map'] = config.get('map')
        assert config.get('map', {}).get('staticAvailable') is True, 'config.map.staticAvailable 应为 true'
        report['checks'].append('config 声明 staticAvailable')
        for member, lng, lat, label in ORIGINS:
            save_origin(page, member, lng, lat, label)
        report['checks'].append('两个公开坐标核验后保存')
        expect(page.locator('.map-modes')).to_have_count(1, timeout=5000)
        report['checks'].append('配置密钥后显示示意图/真实地图切换控件')
        if MODE == 'real':
            page.locator('#plan-consent').check()
            page.locator('[data-action="calculate"]').click()
            expect(page.locator('.venue-card').first).to_be_visible(timeout=180000)
            report['checks'].append('真实 /api/plan 冒烟一次并出推荐')
        page.locator('[data-action="map-mode"][data-id="real"]').click()
        if MODE == 'failure':
            expect(page.locator('.map-error')).to_be_visible(timeout=30000)
            error_text = page.locator('.map-error').inner_text()
            report['map_error'] = error_text
            assert '真实地图加载失败' in error_text and '已保留示意图' in error_text, error_text
            report['checks'].append('静态图失败时回退示意图并显示错误码')
            expect(page.locator('.map-modes')).to_have_count(0, timeout=5000)
            report['checks'].append('失败后本次会话隐藏真实地图切换控件')
            expect(page.locator('.position-map')).to_be_visible(timeout=5000)
            report['checks'].append('失败后示意图仍在')
            page.locator('.map-card').screenshot(path=str(ROOT / 'amap-static-failure.png'))
            report['screenshot'] = str(ROOT / 'amap-static-failure.png')
            report['success'] = not report['page_errors'] and not report['csp_violations'] and not report['amap_requests']
        else:
            expect(page.locator('.static-map-img')).to_be_visible(timeout=30000)
            page.wait_for_function("(() => { const img = document.querySelector('.static-map-img'); return img && img.complete && img.naturalWidth > 0; })()")
            report['checks'].append('真实路网静态图出图')
            img_info = page.evaluate("(() => { const img = document.querySelector('.static-map-img'); return { srcPrefix: img.src.slice(0, 22), width: img.naturalWidth, height: img.naturalHeight, bytes: Math.round((img.src.length - img.src.indexOf(',') - 1) * 3 / 4) }; })()")
            report['image'] = img_info
            assert img_info['srcPrefix'].startswith('data:image/'), img_info['srcPrefix']
            legend = page.locator('.map-legend').inner_text()
            assert '测试起点甲' in legend and '测试起点乙' in legend and '聚会点' in legend, legend
            report['checks'].append('图例包含成员编号名字与聚会点')
            assert '浏览器不直连高德' in page.locator('.map-proxy').inner_text()
            report['checks'].append('注明经本地服务端代理、浏览器不直连高德')
            page.locator('.map-card').screenshot(path=str(ROOT / 'amap-static-real.png'))
            report['screenshot'] = str(ROOT / 'amap-static-real.png')
            page.set_viewport_size({'width': 390, 'height': 844})
            page.wait_for_timeout(1500)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            report['checks'].append('390px 真实地图无横向溢出')
            page.locator('.map-card').screenshot(path=str(ROOT / 'amap-static-real-390.png'))
            report['screenshot_390'] = str(ROOT / 'amap-static-real-390.png')
            page.set_viewport_size({'width': 1440, 'height': 1100})
            page.locator('[data-action="map-mode"][data-id="schematic"]').click()
            expect(page.locator('.position-map')).to_be_visible(timeout=5000)
            report['checks'].append('返回示意图正常')
            report['success'] = not report['page_errors'] and not report['csp_violations'] and not report['amap_requests']
    except Exception as error:
        report['failure'] = redact(error).splitlines()[0][:400]
        page.screenshot(path=str(ROOT / f'amap-static-{MODE}-failure.png'), full_page=False)
        report['screenshot_on_failure'] = str(ROOT / f'amap-static-{MODE}-failure.png')
    context.close()
    browser.close()

if MODE == 'real' and report.get('success'):
    config = json.loads(urllib.request.urlopen(f'{BASE}/api/config', timeout=10).read().decode('utf-8'))
    payload = json.dumps({
        'points': [
            {'lng': 121.4, 'lat': 31.2, 'color': '0xD58462', 'label': '1'},
            {'lng': 121.5, 'lat': 31.22, 'color': '0x719B84', 'label': '2'}
        ],
        'venue': {'lng': 121.45, 'lat': 31.2205},
        'consent': True
    }).encode('utf-8')
    request = urllib.request.Request(f'{BASE}/api/staticmap', data=payload, method='POST',
                                     headers={'Content-Type': 'application/json', 'X-App-Token': config['token']})
    started = time.time()
    with urllib.request.urlopen(request, timeout=20) as response:
        body = response.read()
        report['direct_staticmap'] = {'status': response.status, 'content_type': response.headers.get('Content-Type'),
                                      'cache': response.headers.get('X-Staticmap-Cache'), 'bytes': len(body),
                                      'seconds': round(time.time() - started, 2)}

(ROOT / 'amap-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(report, ensure_ascii=False, indent=2))
sys.exit(0 if report.get('success') else 1)

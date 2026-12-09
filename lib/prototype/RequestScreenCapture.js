/*
 * @Author: TonyJiangWJ
 * @Date: 2020-12-30 20:16:48
 * @Last Modified by: TonyJiangWJ
 * @Last Modified time: 2025-05-29 10:22:15
 * @Description: 截图权限申请 + 系统「录制或共享屏幕」授权弹窗自动处理
 */
let { config } = require('../../config.js')(runtime, global)
let singletonRequire = require('../SingletonRequirer.js')(runtime, global)
let widgetUtils = singletonRequire('WidgetUtils')
let logUtils = singletonRequire('LogUtils')
let automator = singletonRequire('Automator')
let fileUtils = null
try {
  fileUtils = singletonRequire('FileUtils')
} catch (e) {
  fileUtils = null
}

/**
 * 新式弹窗（Android 13+）操作步骤（严格固定文案）：
 * 1. 点击「共享或录制的范围」
 * 2. 点击「共享整个屏幕」
 * 3. 点击「开始」或「继续」
 */
const SCOPE_ROW_TEXT = '共享或录制的范围'
const FULL_SCREEN_TEXT = '共享整个屏幕'
const CONFIRM_START_TEXT = '开始'
const CONFIRM_CONTINUE_TEXT = '继续'

/**
 * 老式弹窗（Android 9/10/11 等）：
 * 「要使用“XX”录制或共享屏幕吗？」弹窗，只有一个按钮「立即开始」，点了就直接开始录屏
 */
const LEGACY_TITLE_KEYWORDS = ['录制或共享屏幕', '录制或投射', '录制或共享', '开始录制或投射']
const LEGACY_CONFIRM_KEYWORDS = ['立即开始', 'START NOW', 'Start now', '开始录制', '立即录制', '开始', '允许', '确定']
const LEGACY_EXCLUDE_KEYWORDS = ['取消', '禁止', '拒绝', '结束', '停止', '不再', '暂不', '稍后']
const LEGACY_CHECKBOX_TEXTS = ['不再询问', '不再显示', 'Don\'t ask again']

/**
 * 老式弹窗「立即开始」的兜底点击比例：弹窗为正立方形，按钮贴在弹窗底部居中偏右
 * 相对于整个屏幕的纵向比例约 0.82，横向 0.6（单按钮居中、双按钮右侧为确定）
 */
// 控件完全读不到时的盲点候选，按屏幕宽高比例给出，只取弹窗右下侧避免点到「取消」
const BLIND_TAP_POINTS = [[0.62, 0.82], [0.5, 0.82], [0.62, 0.78], [0.62, 0.86]]

// 控件信息导出次数限制，避免反复失败时刷出大量文件
let dumpUiCount = 0
// 最近一次处理老式弹窗的时间，用于多线程去重
let lastHandleTime = 0

function screenWidth () {
  return (device.width || config.device_width || 1080)
}

function screenHeight () {
  return (device.height || config.device_height || 1920)
}

/**
 * 安全获取控件文案
 */
function nodeText (node) {
  if (!node) return ''
  let text = ''
  let desc = ''
  try {
    text = node.text() || ''
  } catch (e) {
    text = ''
  }
  try {
    desc = node.desc() || ''
  } catch (e) {
    desc = ''
  }
  return text || desc
}

/**
 * 安全获取控件坐标信息
 */
function safeBounds (node) {
  if (!node) return null
  try {
    let b = node.bounds()
    if (!b) return null
    return b
  } catch (e) {
    return null
  }
}

function isBoundsValid (b) {
  return b && b.width() > 2 && b.height() > 2
    && b.left >= 0 && b.top >= 0
    && b.right <= screenWidth() && b.bottom <= screenHeight()
}

/**
 * 按关键词批量查找控件（包含匹配）
 *
 * @param {Array<string>} keywords 关键词
 * @returns {Array} 控件列表
 */
function findByKeywords (keywords) {
  let result = []
  for (let i = 0; i < keywords.length; i++) {
    let nodes = []
    try {
      nodes = selector().textContains(keywords[i]).find() || []
    } catch (e) {
      nodes = []
    }
    for (let j = 0; j < nodes.length; j++) {
      let node = nodes[j]
      if (!node) continue
      let exists = false
      for (let k = 0; k < result.length; k++) {
        if (result[k] === node || nodeText(result[k]) === nodeText(node)) {
          exists = true
          break
        }
      }
      if (!exists) {
        result.push(node)
      }
    }
  }
  return result
}

/**
 * 按精确文案查找控件
 * 统一用 find() 取列表，避免 findOne(0) 在不同 AutoJS 版本上语义不一致（有的版本会一直等待）
 */
function findByText (text, timeout) {
  let deadline = new Date().getTime() + (timeout || 0)
  do {
    let nodes = []
    try {
      nodes = selector().text(text).find() || []
    } catch (e) {
      nodes = []
    }
    if (nodes.length > 0) {
      return nodes[0]
    }
    if (timeout > 0) {
      sleep(120)
    }
  } while (new Date().getTime() < deadline)
  return null
}

/**
 * 点击坐标点：手势点击（绕过控件不可点击、bounds 异常等问题）
 */
function tapPoint (x, y, desc) {
  x = Math.round(x)
  y = Math.round(y)
  if (x <= 2 || y <= 2 || x >= screenWidth() - 2 || y >= screenHeight() - 2) {
    logUtils.debugInfo('点击坐标越界，忽略：' + desc + ' ' + x + ',' + y)
    return false
  }
  try {
    automator.click(x, y)
    sleep(200)
    logUtils.debugInfo('已点击：' + desc + ' -> ' + x + ',' + y)
    return true
  } catch (e) {
    logUtils.debugInfo('手势点击失败 ' + desc + '：' + e)
  }
  return false
}

/**
 * 点击控件中心点
 */
function tapNode (node, desc) {
  let b = safeBounds(node)
  if (isBoundsValid(b)) {
    return tapPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2, desc)
  }
  // bounds 不可用（部分 ROM 的弹窗节点 bounds 为 0）时退回控件点击
  try {
    if (node.click()) {
      sleep(200)
      logUtils.debugInfo('已点击（控件模式）：' + desc)
      return true
    }
  } catch (e) {
    logUtils.debugInfo('控件点击失败 ' + desc + '：' + e)
  }
  return false
}

function isExcluded (node) {
  let text = nodeText(node)
  if (!text) return false
  for (let i = 0; i < LEGACY_EXCLUDE_KEYWORDS.length; i++) {
    if (text.indexOf(LEGACY_EXCLUDE_KEYWORDS[i]) >= 0) {
      return true
    }
  }
  return false
}

/**
 * 是否为老式「录制或共享屏幕」弹窗标题
 */
function findLegacyTitleNode (timeout) {
  let deadline = new Date().getTime() + (timeout || 0)
  do {
    let nodes = findByKeywords(LEGACY_TITLE_KEYWORDS)
    for (let i = 0; i < nodes.length; i++) {
      if (nodeText(nodes[i])) {
        return nodes[i]
      }
    }
    if (timeout > 0) {
      sleep(120)
    }
  } while (new Date().getTime() < deadline)
  return null
}

function isLegacyTitlePresent () {
  return findLegacyTitleNode(0) !== null
}

/**
 * 从标题控件向上找到弹窗容器（比标题大、又不是整屏的那个层级）
 */
function containerBoundsOf (titleNode) {
  let current = titleNode
  let titleBounds = safeBounds(titleNode)
  for (let i = 0; i < 8; i++) {
    let parent = null
    try {
      parent = current.parent()
    } catch (e) {
      parent = null
    }
    if (!parent) return null
    let b = safeBounds(parent)
    if (b && b.width() > screenWidth() * 0.3 && b.height() > screenHeight() * 0.08) {
      let isFullScreen = b.width() >= screenWidth() * 0.99 && b.height() >= screenHeight() * 0.95
      let biggerThanTitle = !titleBounds || (b.height() > titleBounds.height() + 8)
      if (!isFullScreen && biggerThanTitle) {
        return b
      }
    }
    current = parent
  }
  return null
}

/**
 * 在标题下方找确认按钮：优先精确文案，再按关键词包含匹配
 * 关键约束：按钮必须在标题下方、不能是「取消」这类否定按钮
 */
function pickConfirmButton (titleNode) {
  let titleBounds = safeBounds(titleNode)
  let titleCenterY = titleBounds ? (titleBounds.top + titleBounds.bottom) / 2 : 0
  // 1. 精确文案
  for (let i = 0; i < LEGACY_CONFIRM_KEYWORDS.length; i++) {
    let node = findByText(LEGACY_CONFIRM_KEYWORDS[i], 0)
    if (node && !isExcluded(node)) {
      let b = safeBounds(node)
      if (!isBoundsValid(b) || b.centerY() >= titleCenterY) {
        return node
      }
    }
  }
  // 2. 包含匹配，取最靠下的那个（弹窗按钮在底部）
  let candidates = findByKeywords(LEGACY_CONFIRM_KEYWORDS)
  let picked = null
  let pickedY = -1
  for (let i = 0; i < candidates.length; i++) {
    let node = candidates[i]
    if (isExcluded(node)) continue
    let b = safeBounds(node)
    if (!isBoundsValid(b)) continue
    if (b.centerY() < titleCenterY) continue
    if (b.centerY() > pickedY) {
      picked = node
      pickedY = b.centerY()
    }
  }
  return picked
}

/**
 * 兜底：按弹窗容器（找不到就用整屏）的比例推算「立即开始」的位置
 */
function guessConfirmPoint (titleNode) {
  let container = containerBoundsOf(titleNode)
  if (container) {
    return {
      x: container.left + container.width() * 0.5,
      y: container.top + container.height() * 0.82,
      desc: '弹窗比例推算'
    }
  }
  return {
    x: screenWidth() * BLIND_TAP_POINTS[0][0],
    y: screenHeight() * BLIND_TAP_POINTS[0][1],
    desc: '整屏比例推算'
  }
}

/**
 * 勾选「不再询问」（老式弹窗不一定有，尽力而为）
 */
function tickRememberCheckbox () {
  let checkbox = null
  try {
    checkbox = widgetUtils.widgetGetById('android:id/checkbox', 200)
  } catch (e) {
    checkbox = null
  }
  if (checkbox && tapNode(checkbox, '不再询问')) {
    return true
  }
  for (let i = 0; i < LEGACY_CHECKBOX_TEXTS.length; i++) {
    let node = findByText(LEGACY_CHECKBOX_TEXTS[i], 0)
    if (node && tapNode(node, LEGACY_CHECKBOX_TEXTS[i])) {
      return true
    }
  }
  return false
}

/**
 * 导出当前界面的控件信息，便于弹窗结构变化时定位问题
 *
 * @param {string} tag 场景标记
 */
function dumpUi (tag) {
  // 一次运行最多导出三份，避免反复失败时刷出大量文件
  if (dumpUiCount >= 3) {
    logUtils.debugInfo('录屏弹窗控件信息已导出多次，跳过：' + tag)
    return ''
  }
  dumpUiCount++
  let lines = []
  try {
    lines.push('tag=' + tag)
    lines.push('time=' + new Date().toLocaleString())
    try {
      lines.push('package=' + currentPackage() + ' activity=' + currentActivity())
    } catch (e) {
      lines.push('package=unknown')
    }
    lines.push('screen=' + screenWidth() + 'x' + screenHeight() + ' sdk=' + device.sdkInt + ' model=' + device.model)
    let classes = ['android.widget.TextView', 'android.widget.Button', 'android.widget.ImageView', 'android.view.View']
    for (let i = 0; i < classes.length; i++) {
      let nodes = []
      try {
        nodes = selector().className(classes[i]).find() || []
      } catch (e) {
        nodes = []
      }
      for (let j = 0; j < nodes.length; j++) {
        let node = nodes[j]
        let text = ''
        let desc = ''
        let id = ''
        let bounds = ''
        let clickable = ''
        try {
          text = node.text() || ''
        } catch (e) { }
        try {
          desc = node.desc() || ''
        } catch (e) { }
        try {
          id = node.id() || ''
        } catch (e) { }
        try {
          let b = node.bounds()
          bounds = b.left + ',' + b.top + ',' + b.right + ',' + b.bottom
        } catch (e) { }
        try {
          clickable = node.clickable()
        } catch (e) { }
        if (text || desc) {
          lines.push([classes[i], 'id=' + id, 'clickable=' + clickable, 'bounds=' + bounds, 'text=' + text, 'desc=' + desc].join(' | '))
        }
      }
    }
  } catch (e) {
    lines.push('dump error: ' + e)
  }
  let content = lines.join('\n')
  logUtils.debugInfo('录屏弹窗控件信息：\n' + content)
  if (fileUtils) {
    try {
      let logDir = files.join(fileUtils.getCurrentWorkPath(), 'logs')
      try {
        files.ensureDir(logDir + '/')
      } catch (e) { }
      let path = files.join(logDir, 'record_dialog_dump_' + new Date().getTime() + '.txt')
      let result = files.write(path, content)
      logUtils.warnInfo('录屏弹窗控件信息已保存：' + path + ' 结果：' + result)
    } catch (e) {
      logUtils.warnInfo('保存录屏弹窗控件信息失败：' + e)
    }
  }
  return content
}

/**
 * 处理老式「录制或共享屏幕」弹窗：点击「立即开始」
 *
 * 三层策略，避免「能匹配到文案但点不动」：
 * 1. 找到确认按钮控件，按坐标手势点击（不依赖控件 clickable）
 * 2. 按弹窗容器比例推算按钮位置后点击
 * 3. 仍点不掉就导出控件信息，方便定位新结构
 *
 * @param {number} waitTitle 等待标题出现的毫秒
 * @param {boolean} allowDump 失败时是否导出控件信息
 * @returns {boolean} 是否处理掉弹窗
 */
function handleLegacyDialog (waitTitle, allowDump) {
  // 多线程（监视线程 + 申请权限线程）可能同时命中，1.5 秒内只允许处理一次，避免重复点击穿透到下层界面
  if (new Date().getTime() - lastHandleTime < 1500) {
    return false
  }
  let titleNode = findLegacyTitleNode(typeof waitTitle === 'number' ? waitTitle : 600)
  if (!titleNode) {
    return false
  }
  lastHandleTime = new Date().getTime()
  let titleText = nodeText(titleNode)
  logUtils.debugInfo('检测到老式录屏弹窗：' + titleText)
  tickRememberCheckbox()

  for (let round = 0; round < 3; round++) {
    let button = pickConfirmButton(titleNode)
    let clicked = false
    if (button) {
      clicked = tapNode(button, '「' + nodeText(button) + '」')
    }
    if (!clicked) {
      let point = guessConfirmPoint(titleNode)
      clicked = tapPoint(point.x, point.y, '「立即开始」' + point.desc)
    }
    if (!clicked) {
      break
    }
    sleep(700)
    if (!isLegacyTitlePresent()) {
      logUtils.logInfo('老式录屏弹窗已处理：' + titleText)
      return true
    }
    logUtils.debugInfo('点击后弹窗仍在，第 ' + (round + 1) + ' 次重试')
    titleNode = findLegacyTitleNode(600)
    if (!titleNode) {
      return true
    }
  }
  if (allowDump !== false) {
    logUtils.warnInfo('老式录屏弹窗未能自动点击成功，导出控件信息用于排查')
    dumpUi('legacy-dialog-fail')
  }
  return false
}

function isScopeRowPresent () {
  return findByText(SCOPE_ROW_TEXT, 0) !== null
}

/**
 * 新式弹窗：共享或录制的范围 → 共享整个屏幕 → 开始/继续
 */
function handleNewStyleDialog () {
  let row = findByText(SCOPE_ROW_TEXT, 1200)
  if (!row || !tapNode(row, SCOPE_ROW_TEXT)) {
    return false
  }
  sleep(400)
  let fullScreen = findByText(FULL_SCREEN_TEXT, 2000)
  if (!fullScreen || !tapNode(fullScreen, FULL_SCREEN_TEXT)) {
    logUtils.warnInfo('未找到「共享整个屏幕」，中止自动处理，请手动完成授权')
    return false
  }
  sleep(300)
  let remember = widgetUtils.widgetGetById('android:id/checkbox', 300)
  if (!remember) {
    remember = widgetUtils.widgetGetById('com.android.systemui:id/remember', 300)
  }
  if (remember) {
    tapNode(remember, '不再询问')
  }
  let confirm = findByText(CONFIRM_START_TEXT, 1500) || findByText(CONFIRM_CONTINUE_TEXT, 1500)
  if (confirm && tapNode(confirm, '开始/继续')) {
    sleep(300)
    return true
  }
  logUtils.warnInfo('未找到「开始/继续」按钮')
  return false
}

/**
 * 处理系统「使用XX录制或共享屏幕」授权弹窗
 *
 * 新老两种弹窗都兼容，老式弹窗优先判断（旧系统没有共享范围可选）
 *
 * @param {object|number} options { waitTitle: 等待时间, allowDump: 失败是否导出控件信息 }
 * @returns {boolean} 是否处理成功
 */
function handleScreenShareDialogIfNeeded (options) {
  if (typeof options === 'number') {
    options = { waitTitle: options }
  }
  options = options || {}
  let wait = options.waitTitle || 0
  let deadline = new Date().getTime() + wait
  do {
    if (isScopeRowPresent()) {
      return handleNewStyleDialog()
    }
    if (isLegacyTitlePresent()) {
      return handleLegacyDialog(0, options.allowDump)
    }
    if (wait > 0) {
      sleep(150)
    }
  } while (new Date().getTime() < deadline)
  return false
}

/**
 * 全局监视线程：任何时刻弹窗出现都能点掉，不依赖具体是哪段代码在申请截图权限
 * 同一个引擎只启动一次
 */
let watcherStarted = false
function startGlobalWatcher () {
  if (watcherStarted) {
    return
  }
  watcherStarted = true
  try {
    threads.start(function () {
      logUtils.debugInfo('启动录屏授权弹窗监视线程')
      let lastClickTime = 0
      while (true) {
        try {
          if (isScopeRowPresent() || isLegacyTitlePresent()) {
            // 两次点击之间至少间隔 1.2 秒，避免连点
            if (new Date().getTime() - lastClickTime > 1200) {
              lastClickTime = new Date().getTime()
              handleScreenShareDialogIfNeeded({ waitTitle: 0, allowDump: true })
            }
          }
        } catch (e) {
          logUtils.debugInfo('录屏弹窗监视线程异常：' + e)
        }
        sleep(600)
      }
    })
  } catch (e) {
    logUtils.warnInfo('启动录屏弹窗监视线程失败：' + e)
  }
}

// 将处理函数挂载到导出对象上，供其它模块（如 MainExecutor）在任务执行前调用
module.exports = function (landscape) {
  let countDown = new java.util.concurrent.CountDownLatch(1)
  let requestSuccess = false
  startGlobalWatcher()
  let confirmWaitingThread = threads.start(function () {
    sleep(300)
    if (requestSuccess) {
      return
    }
    logUtils.warnInfo(['建议通过ADB授权截图权限，具体见常见问题，授权命令：adb shell appops set {} PROJECT_MEDIA allow', context.packageName])
    let startTime = new Date().getTime()
    let deadline = startTime + 20000
    let blindTapped = false
    let clickCount = 0
    while (!requestSuccess && new Date().getTime() < deadline) {
      try {
        if (handleScreenShareDialogIfNeeded({ waitTitle: 600, allowDump: true })) {
          clickCount++
          logUtils.debugInfo('已尝试自动处理截图授权弹窗，累计：' + clickCount)
          sleep(500)
          continue
        }
        // 弹窗长时间没识别出来（可能是无障碍读不到弹窗文字），先导出控件信息，再按比例盲点「立即开始」
        if (!blindTapped && new Date().getTime() - startTime > 5000) {
          blindTapped = true
          logUtils.warnInfo('未识别到录屏弹窗控件，先导出控件信息，再按比例兜底点击')
          dumpUi('legacy-dialog-blind')
          for (let i = 0; i < BLIND_TAP_POINTS.length; i++) {
            if (requestSuccess) {
              break
            }
            tapPoint(screenWidth() * BLIND_TAP_POINTS[i][0], screenHeight() * BLIND_TAP_POINTS[i][1], '录屏弹窗盲点兜底第' + (i + 1) + '点')
            sleep(700)
          }
          continue
        }
      } catch (e) {
        logUtils.debugInfo('处理截图授权弹窗异常：' + e)
      }
      sleep(400)
    }
    if (!requestSuccess && clickCount === 0) {
      logUtils.warnInfo('未找到截图授权弹窗确认按钮，请手动完成授权', true)
    }
    countDown.countDown()
  })
  let requestThread = threads.start(function () {
    requestSuccess = requestScreenCapture(landscape)
    countDown.countDown()
  })
  let waitResult = countDown.await(20, java.util.concurrent.TimeUnit.SECONDS)
  if (!waitResult) {
    logUtils.warnInfo('请求截屏权限超时')
  }
  logUtils.debugInfo('请求截屏权限结束：' + requestSuccess)
  if (!requestSuccess) {
    logUtils.warnInfo('请求截屏权限失败，如果显示选择应用范围，请在开发者选项中开启 停用屏幕共享防护 具体见常见问题', true)
  }
  confirmWaitingThread.interrupt()
  requestThread.interrupt()
  return requestSuccess
}

module.exports.handleScreenShareDialogIfNeeded = handleScreenShareDialogIfNeeded
module.exports.handleLegacyDialog = function (maxRounds, interval) {
  return handleLegacyDialog(typeof maxRounds === 'number' ? maxRounds : 600)
}
module.exports.startGlobalWatcher = startGlobalWatcher
module.exports.dumpUi = dumpUi
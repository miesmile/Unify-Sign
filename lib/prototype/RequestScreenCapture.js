/*
 * @Author: TonyJiangWJ
 * @Date: 2020-12-30 20:16:48
 * @Last Modified by: TonyJiangWJ
 * @Last Modified time: 2025-05-29 10:22:15
 * @Description:
 */
let { config } = require('../../config.js')(runtime, global)
let singletonRequire = require('../SingletonRequirer.js')(runtime, global)
let widgetUtils = singletonRequire('WidgetUtils')
let logUtils = singletonRequire('LogUtils')
let automator = singletonRequire('Automator')

/**
 * 新式弹窗（Android 13+）操作步骤（严格固定文案，不做模糊/类似匹配）：
 * 1. 点击「共享或录制的范围」
 * 2. 点击「共享整个屏幕」
 * 3. 点击「开始」或「继续」
 */
const SCOPE_ROW_TEXT = '共享或录制的范围'
const FULL_SCREEN_TEXT = '共享整个屏幕'
const CONFIRM_START_TEXT = '开始'
const CONFIRM_CONTINUE_TEXT = '继续'

/**
 * 老式弹窗（旧系统，如「要使用"XX"录制或共享屏幕吗？」）：
 * 没有共享范围可选，只有一个蓝色文字按钮「立即开始」，点它即可开始录屏
 */
const LEGACY_TITLE_KEYWORDS = ['录制或共享屏幕', '录制或共享']
const LEGACY_CONFIRM_TEXTS = ['立即开始', 'START NOW', 'Start now', '开始录制', '允许']
const LEGACY_CHECKBOX_TEXTS = ['不再询问', '不再显示', 'Don\'t ask again']

/**
 * 按固定文案查找控件（text 优先精确匹配，找不到时可退化为包含匹配）
 *
 * @param {string} text 目标文案
 * @param {number} timeout 超时毫秒
 * @param {boolean} contains 是否允许包含匹配
 * @returns {object|null} 找到的控件对象
 */
function findByText (text, timeout, contains) {
  try {
    let target = selector().text(text).findOne(timeout || 0)
    if (target) {
      return target
    }
    if (contains) {
      return selector().textContains(text).findOne(0)
    }
  } catch (e) {
    logUtils.debugInfo('查找控件失败 ' + text + '：' + e)
  }
  return null
}

/**
 * 点击目标控件：优先按坐标手势点击（老机型上无障碍 click 经常无响应），再退回控件点击
 *
 * @param {object} target 控件
 * @param {string} desc 日志描述
 * @returns {boolean} 是否点击成功
 */
function clickTarget (target, desc) {
  if (!target) {
    return false
  }
  let bounds = null
  try {
    bounds = target.bounds()
  } catch (e) {
    bounds = null
  }
  try {
    if (bounds && bounds.width() > 0 && bounds.height() > 0) {
      automator.click(bounds.centerX(), bounds.centerY())
      sleep(250)
      logUtils.debugInfo('已点击：' + desc)
      return true
    }
  } catch (e) {
    logUtils.debugInfo('坐标点击失败 ' + desc + '：' + e)
  }
  try {
    if (target.click()) {
      sleep(250)
      logUtils.debugInfo('已点击：' + desc + '（控件兜底）')
      return true
    }
  } catch (e) {
    logUtils.debugInfo('控件点击失败 ' + desc + '：' + e)
  }
  return false
}

/**
 * 判断当前是否存在老式「录制或共享屏幕」弹窗
 * 必须命中标题文案，避免在其它页面误点「允许」这类通用按钮
 *
 * @param {number} timeout 首个关键字的超时毫秒
 * @returns {boolean} 是否存在
 */
function hasLegacyDialog (timeout) {
  for (let i = 0; i < LEGACY_TITLE_KEYWORDS.length; i++) {
    if (findByText(LEGACY_TITLE_KEYWORDS[i], i === 0 ? (timeout || 0) : 200, true)) {
      return true
    }
  }
  return false
}

/**
 * 尽力勾选老式弹窗里的「不再询问」复选框，勾上后下次不再弹窗
 */
function tickRememberCheckbox () {
  let checkbox = null
  try {
    checkbox = widgetUtils.widgetGetById('android:id/checkbox', 300)
  } catch (e) {
    checkbox = null
  }
  if (checkbox) {
    clickTarget(checkbox, '不再询问')
    return
  }
  for (let i = 0; i < LEGACY_CHECKBOX_TEXTS.length; i++) {
    let node = findByText(LEGACY_CHECKBOX_TEXTS[i], 200)
    if (node) {
      clickTarget(node, LEGACY_CHECKBOX_TEXTS[i])
      return
    }
  }
}

/**
 * 处理老式「录制或共享屏幕」弹窗：点击「立即开始」
 * 弹窗可能延迟出现，因此按轮次重试
 *
 * @param {number} maxRounds 最大尝试轮次
 * @param {number} interval 每轮间隔毫秒
 * @returns {boolean} 是否点掉弹窗
 */
function handleLegacyDialog (maxRounds, interval) {
  maxRounds = maxRounds || 6
  interval = interval || 400
  for (let round = 0; round < maxRounds; round++) {
    if (!hasLegacyDialog(round === 0 ? 600 : 0)) {
      if (round === 0) {
        return false
      }
      sleep(interval)
      continue
    }
    logUtils.debugInfo('检测到老式「录制或共享屏幕」弹窗')
    tickRememberCheckbox()
    for (let i = 0; i < LEGACY_CONFIRM_TEXTS.length; i++) {
      let button = findByText(LEGACY_CONFIRM_TEXTS[i], i === 0 ? 800 : 100, true)
      if (button && clickTarget(button, '「' + LEGACY_CONFIRM_TEXTS[i] + '」')) {
        logUtils.logInfo('老式录屏弹窗已处理：点击「' + LEGACY_CONFIRM_TEXTS[i] + '」')
        return true
      }
    }
    sleep(interval)
  }
  return false
}

/**
 * 处理系统「使用XX录制或共享屏幕」授权弹窗
 *
 * 兼容两种系统：
 * 1. 新式（Android 13+）：「共享或录制的范围」→「共享整个屏幕」→「开始 / 继续」
 * 2. 老式（旧机型）：直接点击「立即开始」
 *
 * @returns {boolean} 是否处理成功
 */
function handleScreenShareDialogIfNeeded () {
  // 老式弹窗优先判断：旧系统没有「共享或录制的范围」这一行，只按新式流程走会一直等不到控件
  if (hasLegacyDialog(600)) {
    return handleLegacyDialog()
  }
  // 步骤1：点击「共享或录制的范围」（新式弹窗的标志）
  let row = findByText(SCOPE_ROW_TEXT, 600)
  if (row && clickTarget(row, SCOPE_ROW_TEXT)) {
    sleep(400)
    // 步骤2：点击「共享整个屏幕」
    let fullScreen = findByText(FULL_SCREEN_TEXT, 2000)
    if (!fullScreen || !clickTarget(fullScreen, FULL_SCREEN_TEXT)) {
      logUtils.warnInfo('未找到「共享整个屏幕」，中止自动处理，请手动完成授权')
      return false
    }
    sleep(300)
    // 勾选「不再询问」（尽力而为，部分系统弹窗提供，勾选后不再每次弹窗）
    let remember = widgetUtils.widgetGetById('android:id/checkbox', 300)
    if (!remember) {
      remember = widgetUtils.widgetGetById('com.android.systemui:id/remember', 300)
    }
    if (remember) {
      clickTarget(remember, '不再询问')
    }
    // 步骤3：点击「开始」，找不到再点「继续」
    let confirm = findByText(CONFIRM_START_TEXT, 1500) || findByText(CONFIRM_CONTINUE_TEXT, 1500)
    if (confirm && clickTarget(confirm, '开始/继续')) {
      sleep(300)
      return true
    }
    logUtils.warnInfo('未找到「开始/继续」按钮')
    return false
  }
  // 新式弹窗也没识别到时，再兜一次老式按钮（应对部分机型文案变体）
  return handleLegacyDialog(2, 300)
}

// 将处理函数挂载到导出对象上，供其它模块（如 MainExecutor）在任务执行前调用
module.exports = function (landscape) {
  let countDown = new java.util.concurrent.CountDownLatch(1)
  let requestSuccess = false
  let confirmWaitingThread = threads.start(function () {
    sleep(300)
    if (requestSuccess) {
      return
    }
    logUtils.warnInfo(['建议通过ADB授权截图权限，具体见常见问题，授权命令：adb shell appops set {} PROJECT_MEDIA allow', context.packageName])
    // 弹窗可能延迟出现，持续尝试处理直到 requestScreenCapture 返回或整体超时
    let deadline = new Date().getTime() + 12000
    let clicked = false
    while (!requestSuccess && new Date().getTime() < deadline) {
      try {
        if (handleScreenShareDialogIfNeeded()) {
          clicked = true
          logUtils.debugInfo('已尝试自动处理截图授权弹窗')
          // 点击可能没生效（老机型偶发），等一会儿仍无权限就继续重试
          sleep(600)
          if (requestSuccess) {
            break
          }
          continue
        }
      } catch (e) {
        logUtils.debugInfo('处理截图授权弹窗异常：' + e)
      }
      sleep(600)
    }
    if (!requestSuccess && !clicked) {
      logUtils.warnInfo('未找到截图授权弹窗确认按钮，请手动完成授权', true)
    }
    countDown.countDown()
  })
  let requestThread = threads.start(function () {
    requestSuccess = requestScreenCapture(landscape)
    countDown.countDown()
  })
  let waitResult = countDown.await(15, java.util.concurrent.TimeUnit.SECONDS)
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
module.exports.handleLegacyDialog = handleLegacyDialog

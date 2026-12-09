const SubTaskComponent = {
  name: 'SubTaskComponent',
  data () {
    return {
      subTaskChecked: []
    }
  },
  props: {
    subTasks: Array,
  },
  watch: {
    subTaskChecked: {
      deep: true,
      immediate: false,
      handler: function (v) {
        this.subTasks.forEach(s => s.enabled = false)
        if (v && v.length > 0) {
          this.subTasks.filter(s => v.indexOf(s.taskCode) > -1).forEach(s => s.enabled = true)
        }
        console.log('sub task changed to:', JSON.stringify(this.subTasks))
      }
    },
    subTasks: {
      deep: true,
      immediate: true,
      handler: function (v) {
        let newSubTaskChecked = this.subTasks
          .filter(v => v.enabled === true || v.enabled === 'true')
          .map(v => v.taskCode)
        if (JSON.stringify(newSubTaskChecked) != JSON.stringify(this.subTaskChecked)) {
          console.log('触发更新', JSON.stringify(newSubTaskChecked), JSON.stringify(this.subTaskChecked))
          this.subTaskChecked = newSubTaskChecked
        }
      }
    }
  },
  methods: {
    toggleSubTask (index) {
      console.log('变更子任务索引：', index)
      this.$refs.subTaskCheckboxes[index].toggle()
    },
  },
  mounted () {
    this.subTaskChecked = this.subTasks
      .filter(v => v.enabled === true || v.enabled === 'true')
      .map(v => v.taskCode)
  },
  template: `
  <van-checkbox-group v-model="subTaskChecked">
    <van-cell-group style="padding-left: 0.45rem; font-size: 10px;">
      <van-cell v-for="(subTask,index) in subTasks" :key="subTask.taskCode" :title="subTask.taskName" clickable @click="toggleSubTask(index)" stop-propagation>
        <template #icon>
          <van-checkbox :name="subTask.taskCode" ref="subTaskCheckboxes" style="margin-right: 1rem" />
        </template>
      </van-cell>
    </van-cell-group>
  </van-checkbox-group>
  `
}

/**
 * 签到配置
 */
const SignConfig = {
  name: 'SignConfig',
  mixins: [mixin_common],
  components: { SubTaskComponent },
  data () {
    return {
      checked: [],
      configs: {
        supported_signs: [
          {
            name: '蚂蚁积分签到',
            taskCode: 'AntCredits',
            script: 'AntCredits.js',
            enabled: true
          },
          {
            name: '京东签到',
            taskCode: 'JingDong',
            script: 'JingDongBeans.js',
            enabled: true,
            subTasks: [
              {
                taskCode: 'beanSign',
                taskName: '签到',
                enabled: true,
              },
              {
                taskCode: 'doubleSign',
                taskName: '双签领豆',
                enabled: false,
              },
              {
                taskCode: 'plantBean',
                taskName: '种豆得豆',
                enabled: true,
              },
              {
                taskCode: 'drugSign',
                taskName: '京东买药',
                enabled: true,
              }
            ]
          },
          {
            name: '淘金币签到',
            taskCode: 'Taobao',
            script: 'Taobao-Coin.js',
            enabled: true
          },
          {
            name: '叮咚签到',
            taskCode: 'DingDong',
            script: 'DingDong.js',
            enabled: true,
            subTasks: [
              {
                taskCode: 'creditSign',
                taskName: '积分签到',
                enabled: true,
              },
              {
                taskCode: 'fishpond',
                taskName: '鱼塘签到',
                enabled: true,
              },
              {
                taskCode: 'orchard',
                taskName: '叮咚果园',
                enabled: true,
              }
            ]
          },
          {
            name: '微博积分签到',
            taskCode: 'Weibo',
            script: 'Weibo.js',
            enabled: true
          },
          {
            name: '支付宝商家积分签到',
            taskCode: 'AlipayMerchant',
            script: 'AlipayMerchantCredits.js',
            enabled: true
          }
        ]
      },
      settingPage: {
        'DingDong': '/basic/sign/dingdong',
        'Weibo': '/basic/sign/weibo',
        'BBFarm': '/basic/sign/bbFarm',
        'JingDong': '/basic/sign/jingdong',
      }
    }
  },
  methods: {
    onConfigLoad: function (config) {
      console.log('加载完毕：current supported signs:', JSON.stringify(this.configs.supported_signs))
      this.checked = this.collectChecked()
      console.log('checked:', JSON.stringify(this.checked))
    },
    /**
     * 兼容 enabled 被存成字符串 'false'/'true' 的历史数据
     * （旧版本经 bridge 保存后可能出现字符串，必须按真实布尔判断，否则 'false' 会被当成启用）
     */
    toBool (value) {
      return value === true || value === 'true' || value === 1 || value === '1'
    },
    collectChecked () {
      return (this.configs.supported_signs || [])
        .filter(v => this.toBool(v.enabled))
        .map(v => v.taskCode)
    },
    isChecked (sign) {
      return !!sign && this.checked.indexOf(sign.taskCode) > -1
    },
    toggleSign (sign) {
      this.setChecked(sign, !this.isChecked(sign))
    },
    /**
     * 直接以 checked 数组为准设置某个签到任务的选中状态
     * 不依赖 van-checkbox-group 的 name 匹配，也不依赖 $refs 下标，
     * 避免两个任务被绑在一起、导致「必须选一个，没法都不选」
     */
    setChecked (sign, value) {
      if (!sign || !sign.taskCode) {
        return
      }
      let index = this.checked.indexOf(sign.taskCode)
      if (value && index < 0) {
        this.checked.push(sign.taskCode)
      } else if (!value && index > -1) {
        this.checked.splice(index, 1)
      }
      this.syncSignEnabled()
      // 每次点选立即落盘，避免退出页面前没保存导致重新进入后又变回选中
      this.saveConfigs()
    },
    /**
     * 按 checked 重新计算每个任务的 enabled
     * 子任务有启用的任务保持启用（子任务页面独立控制）
     */
    syncSignEnabled () {
      (this.configs.supported_signs || []).forEach(sign => {
        let hasEnabledSubTask = !!(sign.subTasks && sign.subTasks.length > 0
          && sign.subTasks.filter(st => this.toBool(st.enabled)).length > 0)
        sign.enabled = this.isChecked(sign) || hasEnabledSubTask
      })
      console.log('当前启用任务：', JSON.stringify(this.checked))
    },
    doSetting (taskCode) {
      this.$router.push(this.settingPage[taskCode])
    },
    hasSetting (taskCode) {
      return !!this.settingPage[taskCode]
    },
    toScheduleList: function () {
      this.$router.push('/basic/sign/scheduleList')
    },
    toScheduleConfig: function (taskCode) {
      this.$router.push({ path: '/basic/sign/schedule', query: { taskCode: taskCode } })
    },
    manageGroup: function () {
      this.$router.push('/basic/sign/groupList')
    },
    executeTask: function (taskInfo) {
      $app.invoke('executeTask', { taskInfo: taskInfo })
    }
  },
  watch: {
    checked: function (v) {
      console.log('before change', JSON.stringify(v))
      this.syncSignEnabled()
    }
  },
  mounted () {
    this.checked = this.collectChecked()
  },
  beforeDestroy () {
    console.log('组件销毁，当前配置信息：', JSON.stringify(this.configs))
  },
  template: `<div>
    <van-divider content-position="left">
      设置启用的签到
    </van-divider>
    <tip-block style="margin-bottom: 1rem;">
      <span>左右滑动可以进行设置</span>
      <van-button plain hairline type="primary" size="mini" style="margin: 0 0.3rem;"  @click="toScheduleList">查看执行计划</van-button>
      <van-button plain hairline type="warning" size="mini" style="margin: 0 0.3rem;"  @click="manageGroup">管理执行分组</van-button>
    </tip-block>
    <van-cell-group>
        <template v-for="(supportedSign,index) in configs.supported_signs">
        <van-swipe-cell :key="'sign-' + supportedSign.taskCode" stop-propagation>
          <template #left>
            <div style="display:flex;height: 100%;">
              <van-button square type="primary" text="设置执行时间" @click="toScheduleConfig(supportedSign.taskCode)"/>
            </div>
          </template>
          <van-cell clickable :title="supportedSign.name + supportedSign.taskCode" @click="toggleSign(supportedSign)" >
            <template #right-icon>
              <span @click.stop="toggleSign(supportedSign)">
                <van-checkbox :value="isChecked(supportedSign)" v-show="!supportedSign.subTasks || supportedSign.subTasks.length == 0" />
              </span>
            </template>
          </van-cell>
          <template #right>
            <div style="display:flex;height: 100%;">
              <van-button square type="primary" text="更多设置" @click="doSetting(supportedSign.taskCode)" v-if="hasSetting(supportedSign.taskCode)" style="height: 100%"/>
              <van-button square type="warning" text="单次执行" @click="executeTask(supportedSign)" style="height: 100%"/>
            </div>
          </template>
        </van-swipe-cell>
        <sub-task-component v-if="supportedSign.subTasks && supportedSign.subTasks.length > 0"
          :key="'sub-' + supportedSign.taskCode"
          :sub-tasks="supportedSign.subTasks" />
        </template>
      </van-cell-group>
  </div>`
}

type EnterKeyEvent = {
  key: string;
  shiftKey: boolean;
  keyCode?: number;
  nativeEvent: { isComposing?: boolean };
};

/**
 * 这次回车是不是「发送」。
 * 用拼音等输入法时，回车是在选字，不能把半句话发出去；苹果浏览器选字时只能从 keyCode 229 认出来。
 */
export function isSendKey(event: EnterKeyEvent): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229;
}

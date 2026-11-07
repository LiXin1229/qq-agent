// esbuild 用 loader: 'text' 把 .css 打成字符串模块，这里只是让 TypeScript 认识这种导入。
declare module '*.css' {
  const text: string
  export default text
}

// esbuild 用 loader: 'dataurl' 把 .png 打成 data URI 字符串，同样让 TypeScript 认识。
declare module '*.png' {
  const url: string
  export default url
}

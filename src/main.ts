import { createApp } from "vue";
import { createPinia } from "pinia";
import "katex/dist/katex.min.css";
import App from "./App.vue";
import { initFluentScrollbars } from "./core/ui/fluentScrollbar";
import "./styles/main.css";

initFluentScrollbars();

const app = createApp(App);
app.use(createPinia());
app.mount("#app");


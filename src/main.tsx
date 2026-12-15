import { render } from 'preact'
import { App } from './App'
import { boot } from './store'
import './styles.css'
import { Updates } from './Updates'

boot()
render(<><App /><Updates /></>, document.getElementById('app')!)

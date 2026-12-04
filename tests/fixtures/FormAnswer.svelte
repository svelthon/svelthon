<script lang="py">
from transport_data import describe
form: dict = None
</script>

<p>{describe(form["value"]) if form else "no form"}</p>

import { AuthCollection, BaseCollection, Field } from "@gettersethya/mira-client"
import { defineRule } from "@gettersethya/mira/browser"

export const Users = AuthCollection.define("users", {
  name: Field.text({ required: false })
})

export const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true }),
  body: Field.text({ required: false }),
  author: Field.relation(Users, { required: true }),
  attachment: Field.file({
    required: false,
    protected: true,
    mimeTypes: ["image/png", "image/jpeg", "image/webp", "text/plain"]
  })
})

export const userRules = defineRule(Users, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public()
}))

export const postRules = defineRule(Posts, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.authId(Users).neq(R.literal("")),
  update: R.field("author").eq(R.authId(Users)),
  delete: R.field("author").eq(R.authId(Users))
}))
